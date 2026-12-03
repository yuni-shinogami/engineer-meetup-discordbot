"""エンジニア集会の LT を録画 → LT ごとに分割 → YouTube へアップロードする（gaming-laptop 側）。

Bot からは Request-Recorder.ps1 経由で呼ばれ、結果を JSON 1 行で標準出力に返す。

  start  {"event": "...", "location": "wrld_...:..."}   OSC で移動 → 録画開始
  mark   {"lt_id": "...", "title": "...", "speaker": "...", "archive_policy": "public|unlisted|none"}
  end    {}                                             区切り（ここから次の mark までは捨てる）
  stop   {}                                             録画停止（編集・アップロードは pipeline タスクが続ける）
  status {}                                             最新セッションの状態
  live   {"title": "...", "description": "..."}         配信用画面を 4 アングルにし、LT 動画と同じレイアウトで限定公開の配信を始める
  endlive {}                                            枠を終了して配信を止め、OBS のプロファイルを元に戻す
  liveview {"view": "slide|camera"} / {"angle": 1-3}   配信中に、大きな領域に出す枠（スライド⇔右上のセル）や、右上のセルのアングルを切り替える

手で使うもの:
  pipeline <セッション>   編集 → アップロード（タスク LT-Recorder-Pipeline から呼ばれる）
  move [world]            OSC ルートだけ実行（位置の調整用）
  youtube-check           youtube-gateway に繋がるか・どのチャンネルとしてアップするかを確かめる
"""
import argparse, base64, datetime as dt, io, json, math, os, re, subprocess, sys, time, tomllib, traceback
import urllib.error, urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parent
CFG = tomllib.loads((ROOT / "config.toml").read_text(encoding="utf-8"))
OUT = Path(os.path.expandvars(CFG["output"]["dir"]))
LATEST = OUT / "latest.json"
LIVE = OUT / "live.json"   # 「🔴 配信開始」で作った枠と、配信を始める前の OBS のプロファイル
VRC_LOGS = Path(os.environ["USERPROFILE"]) / "AppData/LocalLow/VRChat/VRChat"
ARCHIVE_POLICIES = ("public", "unlisted", "none")
LOCATION_PATTERN = re.compile(r"^wrld_[0-9a-f-]{36}:[A-Za-z0-9]+(~[A-Za-z]+\([A-Za-z0-9_.-]+\))*$")


class UserError(Exception):
    """Bot にそのまま見せてよい失敗"""


def log(msg):
    line = f"{dt.datetime.now():%Y-%m-%d %H:%M:%S} {msg}"
    with open(OUT / "recorder.log", "a", encoding="utf-8") as f:
        f.write(line + "\n")
    print(line, file=sys.stderr, flush=True)  # Bot は stdout の JSON だけを読む


def load(path):
    return json.loads(Path(path).read_text(encoding="utf-8-sig"))


def save(path, data):
    tmp = Path(path).with_suffix(".tmp")
    tmp.write_text(json.dumps(data, ensure_ascii=False, indent=2), encoding="utf-8")
    tmp.replace(path)


def latest_session():
    if not LATEST.exists():
        raise UserError("録画セッションがありません")
    sdir = Path(load(LATEST)["dir"])
    return sdir, load(sdir / "session.json")


def recording_session():
    sdir, s = latest_session()
    if s["state"] != "recording":
        raise UserError("録画中ではありません")
    return sdir, s


# ---------- OBS ----------

# OBS WebSocket のリクエストの結果のうち、「OBS がまだ準備できていない」（起動直後など）
OBS_NOT_READY = 207


def obs():
    import obsws_python as obsws
    import obsws_python.error  # noqa: F401  （obsws.error.OBSSDKRequestError を使う）
    conf = load(Path(os.environ["APPDATA"]) / "obs-studio/plugin_config/obs-websocket/config.json")

    def connect():
        return obsws.ReqClient(host="localhost", port=conf["server_port"], password=conf["server_password"], timeout=10)

    def ready(c, deadline):
        # WebSocket が開いても、起動したばかりの OBS はしばらく「まだ準備ができていない」（207）を返すので、返らなくなるまで待つ
        while True:
            try:
                c.get_record_status()
                return c
            except obsws.error.OBSSDKRequestError as ex:
                if ex.code != OBS_NOT_READY:
                    raise
                if time.time() > deadline:
                    raise UserError("OBS の起動が終わりません（OBS の画面を確かめてください）") from ex
                time.sleep(2)

    try:
        c = connect()
    except Exception:
        c = None
    if c is not None:
        return ready(c, time.time() + 60)
    # OBS が起動していなければ、タスク LT-Recorder-OBS でログイン中のデスクトップに起動して、WebSocket が開くのを待つ
    log("OBS に接続できないので起動します")
    subprocess.run(["schtasks", "/run", "/tn", "LT-Recorder-OBS"], capture_output=True)
    deadline = time.time() + 90
    while True:
        time.sleep(2)
        try:
            c = connect()
        except Exception as ex:
            if time.time() > deadline:
                raise UserError(f"OBS に接続できません（起動していて WebSocket が有効か確認してください）: {ex}") from ex
            continue
        return ready(c, deadline)


def ensure_scene(c):
    scene = CFG["obs"]["scene"]
    window = "VRChat:UnityWndClass:VRChat.exe"
    if scene not in [s["sceneName"] for s in c.get_scene_list().scenes]:
        c.create_scene(scene)
        c.create_input(scene, f"{scene} 映像", "game_capture",
                       {"capture_mode": "window", "window": window, "priority": 2, "capture_cursor": False}, True)
        c.create_input(scene, f"{scene} 音声", "wasapi_process_output_capture",
                       {"window": window, "priority": 2}, True)
        log(f"OBS にシーン「{scene}」を作成")
    c.set_current_program_scene(scene)


def record_seconds(c):
    st = c.get_record_status()
    if not st.output_active:
        raise UserError("OBS が録画していません")
    return st.output_duration / 1000


# ---------- VRChat ----------

def current_location():
    """いま VRChat が入っているインスタンス（最新ログの最後の Joining 行）"""
    logs = sorted(VRC_LOGS.glob("output_log_*.txt"), key=lambda p: p.stat().st_mtime)
    if not logs:
        return None
    joins = re.findall(r"\[Behaviour\] Joining (wrld_\S+)", logs[-1].read_text(encoding="utf-8", errors="replace"))
    return joins[-1] if joins else None


def vrchat_running():
    out = subprocess.run(["tasklist", "/fi", "imagename eq VRChat.exe", "/fo", "csv", "/nh"],
                         capture_output=True, text=True).stdout
    return "VRChat.exe" in out


def vrchat_hang():
    """VRChat が固まっていれば理由を返す（動いていない・動いているなら None）。
    在室中はワールドが毎秒自分の位置をログに書くので、ログの最後の行の時刻が古ければ固まっている。
    Windows の「応答なし」は SSH（別のセッション）からは正しく見えないので使わない"""
    if not vrchat_running():
        return None
    logs = sorted(VRC_LOGS.glob("output_log_*.txt"), key=lambda p: p.stat().st_mtime)
    if not logs:
        return None
    with open(logs[-1], "rb") as f:
        f.seek(max(0, f.seek(0, 2) - 8192))
        tail = f.read().decode("utf-8", errors="replace")
    stamps = re.findall(r"^(\d{4}\.\d{2}\.\d{2} \d{2}:\d{2}:\d{2})", tail, re.M)
    if not stamps:
        return None
    age = (dt.datetime.now() - dt.datetime.strptime(stamps[-1], "%Y.%m.%d %H:%M:%S")).total_seconds()
    if age < CFG["vrchat"].get("hang_sec", 60):
        return None
    return f"VRChat が固まっているようです（ログが {fmt(age)} 止まっています）"


# ワールドが人流解析のために 1 秒ごとに出す自分の位置。「協力する」を選んだときだけ出る
POSE_PATTERN = re.compile(r"^(\S+ \S+) .*\[Player Position\]\d+,\"[^\"]*\",([-\d.]+),([-\d.]+),([-\d.]+),[-\d.]+,([-\d.]+)")


def read_pose():
    """最新ログの末尾から、自分の (時刻, x, y, z, 向き) を返す。向きは +z が 0°、右回りに増える"""
    logs = sorted(VRC_LOGS.glob("output_log_*.txt"), key=lambda p: p.stat().st_mtime)
    if not logs:
        return None
    with open(logs[-1], "rb") as f:
        f.seek(max(0, f.seek(0, 2) - 65536))
        tail = f.read().decode("utf-8", errors="replace").splitlines()
    for line in reversed(tail):
        if m := POSE_PATTERN.match(line):
            t = dt.datetime.strptime(m.group(1), "%Y.%m.%d %H:%M:%S")
            return t, *map(float, m.group(2, 3, 4, 5))
    return None


def fresh_pose(after, timeout=4.0):
    """after より後に記録された位置を待つ（ログは 1 秒刻み）"""
    deadline = time.time() + timeout
    while time.time() < deadline:
        pose = read_pose()
        if pose and pose[0] > after:
            return pose
        time.sleep(0.2)
    raise UserError("VRChat のログに位置が出ていません（入室時のダイアログで「協力する」を選べているか確認してください）")


# ワールド（RestrictedTeleportHotkeys）がゆにSub のときだけ 1 秒ごとに出す姿勢。
# 上下の視線（度。上が +）と、頭の高さ ÷ 立ったときの目の高さ（立って 1 前後、しゃがみ・伏せで下がる）
SUB_POSE_PATTERN = re.compile(r"^(\S+ \S+) .*\[YuniSub Pose\] ([-\d.]+),([-\d.]+)")


def fresh_sub_pose(after, timeout=4.0):
    """after より後に記録された (時刻, 上下の視線, 頭の高さの比) を待つ"""
    logs = sorted(VRC_LOGS.glob("output_log_*.txt"), key=lambda p: p.stat().st_mtime)
    deadline = time.time() + timeout
    while logs and time.time() < deadline:
        with open(logs[-1], "rb") as f:
            f.seek(max(0, f.seek(0, 2) - 65536))
            tail = f.read().decode("utf-8", errors="replace").splitlines()
        for line in reversed(tail):
            if m := SUB_POSE_PATTERN.match(line):
                t = dt.datetime.strptime(m.group(1), "%Y.%m.%d %H:%M:%S")
                if t > after:
                    return t, float(m.group(2)), float(m.group(3))
                break
        time.sleep(0.2)
    raise UserError("VRChat のログに姿勢が出ていません（ワールドが姿勢のログに対応しているか確認してください）")


def angle_diff(target, current):
    return (target - current + 540) % 360 - 180


def desktop_input(dx=0, dy=0, click=False, keys=""):
    """マウス・キーボード入力はデスクトップのセッションでないと VRChat に届かないので、タスク経由で送る"""
    click_log = ROOT / "click.log"
    before = click_log.stat().st_mtime if click_log.exists() else 0
    (ROOT / "click.txt").write_text(f"{dx} {dy} {int(click)} {keys}".strip(), encoding="ascii")
    subprocess.run(["schtasks", "/run", "/tn", "LT-Recorder-Click"], capture_output=True, check=True)
    deadline = time.time() + 30
    while time.time() < deadline:
        time.sleep(0.3)
        if click_log.exists() and click_log.stat().st_mtime != before:
            last = click_log.read_text(encoding="utf-8-sig").splitlines()[-1]
            if "失敗" in last:
                raise UserError(f"デスクトップ入力に失敗しました: {last}")
            return
    raise UserError("デスクトップ入力のタスクが応答しません")


def screenshot(c):
    """録画シーン（VRChat の画面）を 960x540 で撮る"""
    from PIL import Image
    r = c.get_source_screenshot(CFG["obs"]["scene"], "png", 960, 540, -1)
    return Image.open(io.BytesIO(base64.b64decode(r.image_data.split(",", 1)[1]))).convert("RGB")


def canvas_is_quad(img):
    """Streamer Mode の配信用画面が 4 アングルか。
    4 アングルでは、右下の小窓に左上の枠（登壇者の寄り）と同じ映像が縮小して映る。簡易版（スライド全面 + 小窓）や
    オフでは左上が別の映像になるので、両者の差で見分ける。スライドが映っていてもいなくても使える
    （11/2 の実測: 4 アングルで差 2〜8、それ以外で 74〜143）"""
    import numpy as np
    w, h = img.size
    pip = img.crop((round(w * 1090 / 1280), round(h * 604 / 720), round(w * 1260 / 1280), round(h * 700 / 720)))
    tl = np.asarray(img.crop((0, 0, w // 2, h // 2)).resize(pip.size), float)
    return np.abs(np.asarray(pip, float) - tl).mean() < 30


def vrchat_frame(c):
    """VRChat の画面を 1920x1080 で撮る。今のシーンにある VRChat のゲームキャプチャから撮る
    （映っていないシーンのキャプチャは真っ黒になることがあり、ラジオのシーンは上にカメラの映像などが重なるため）"""
    import numpy as np
    from PIL import Image
    scene = c.get_current_program_scene().current_program_scene_name
    for item in c.get_scene_item_list(scene).scene_items:
        if item.get("inputKind") != "game_capture" or not item["sceneItemEnabled"]:
            continue
        r = c.get_source_screenshot(item["sourceName"], "png", 1920, 1080, -1)
        img = np.asarray(Image.open(io.BytesIO(base64.b64decode(r.image_data.split(",", 1)[1]))).convert("RGB"))
        if img.max() > 0:
            return img
    raise UserError(f"OBS の今のシーン（{scene}）に VRChat の画面が映っていません")


# メニューのカーソル（黒い縁取りの緑の矢印）の色と形。形は assets/cursor_mask.png（左上が矢印の先＝押す位置）
CURSOR_COLOR = (25, 215, 155)


def find_cursor(img):
    """VRChat の画面からメニューのカーソルの先の位置と、形の一致度（1 で完全に一致）を返す。
    緑の矢印の形と、そのまわりが緑でないこと（黒い縁）を合わせて見るので、緑のボタンや文字とは区別できる
    （12/3 の実測: カーソルがあれば 0.95 以上、なければ 0.3 未満）"""
    import cv2
    import numpy as np
    shape = (cv2.imread(str(ROOT / "assets" / "cursor_mask.png"), cv2.IMREAD_GRAYSCALE) > 127).astype(np.uint8)
    pad = 3
    shape = np.pad(shape, pad)
    ring = cv2.dilate(shape, np.ones((2 * pad + 1, 2 * pad + 1), np.uint8)) - shape
    kernel = shape.astype(np.float32) - ring.astype(np.float32) * (shape.sum() / ring.sum())
    teal = (np.abs(img.astype(int) - CURSOR_COLOR).sum(2) < 120).astype(np.float32)
    score = cv2.filter2D(teal, -1, kernel, anchor=(0, 0), borderType=cv2.BORDER_CONSTANT) / shape.sum()
    y, x = np.unravel_index(np.argmax(score), score.shape)
    return int(x) + pad, int(y) + pad, float(score[y, x])


def hud_visible(frame):
    """デスクトップ HUD（左上の Esc・R・Tab・Y）が見えているか。配信用画面（Streamer Mode）は HUD の上に描かれるので、
    見えていれば配信用画面はオフ。「Esc」の文字の箱は暗い地に白い文字なので、暗い画素の割合とばらつきで見る
    （12/3 の実測: オフで暗い画素 0.75・ばらつき 48、オンでは配信用画面の画で 0・0）"""
    g = frame[86:104, 40:82].astype(float).mean(2)
    return bool((g < 90).mean() > 0.5 and g.std() > 20)


def ui_mode(img):
    """左上のデスクトップ HUD で、今の操作の状態を見分ける。メニューが開いていると「Esc」、カメラなどでカーソルを
    出しているときは「Tab」の文字の箱が緑で塗られる（12/3 の実測: 緑の割合 0.84・0.22、閉じていれば 0）。
    カーソルの形で見分けるとアバターの服などを、アイコン全体で見分けると半透明の HUD に透けた景色（タグの入力パネル）を
    見間違えたので、文字の箱だけを見る。"menu" / "cursor" / None を返す"""
    import numpy as np

    def teal(x0, y0, x1, y1):
        return float((np.abs(img[y0:y1, x0:x1].astype(int) - CURSOR_COLOR).sum(2) < 120).mean())
    if teal(40, 86, 82, 104) > 0.5:
        return "menu"
    if teal(178, 86, 220, 104) > 0.1:
        return "cursor"
    return None


def click_menu(c, target, label, tolerance=4):
    """メニューの target（VRChat の画面 1920x1080 の座標）を押す。マウスを動かした量どおりにカーソルが動くとは限らない
    （大きいメニューの中では 1 割ほど行き過ぎる）ので、画面でカーソルを探し、target に着いたのを確かめてから押す。
    カーソルが見つからなければ押さずに止める（買い物の画面などを押さないように）"""
    v = CFG["vrchat"]
    for _ in range(6):
        img = vrchat_frame(c)
        if ui_mode(img) != "menu":
            raise UserError(f"メニューが開いていません（「{label}」を押す前）")
        x, y, score = find_cursor(img)
        if score < 0.8:
            raise UserError(f"メニューのカーソルが見つかりません（「{label}」を押す前）")
        dx, dy = target[0] - x, target[1] - y
        log(f"  「{label}」 カーソル=({x},{y}) ずれ=({dx},{dy})")
        if abs(dx) <= tolerance and abs(dy) <= tolerance:
            desktop_input(click=True)
            time.sleep(2)
            return
        desktop_input(dx=round(dx / v["mouse_scale"]), dy=round(dy / v["mouse_scale"]))
        time.sleep(0.5)
    raise UserError(f"カーソルを「{label}」に合わせられませんでした")


def join_key():
    """いまの入室を表す値（VRChat を起動し直すとログのファイルが、入り直すとインスタンスが変わる）"""
    logs = sorted(VRC_LOGS.glob("output_log_*.txt"), key=lambda p: p.stat().st_mtime)
    return f"{logs[-1].name if logs else ''}|{current_location()}"


def osc_move(world_id, routes="routes"):
    """route の steps を順に実行する。歩くときは毎回ログで現在地と向きを見て、向き直してから歩く。
    routes は config.toml の表の名前（LT 録画は routes、ラジオ準備は radio_routes）"""
    from pythonosc.udp_client import SimpleUDPClient
    route = CFG.get(routes, {}).get(world_id)
    if not route:
        return None
    v = CFG["vrchat"]
    osc = SimpleUDPClient("127.0.0.1", v["osc_port"])

    def hold(axis, value, sec):
        osc.send_message("/input/" + axis, float(value))
        time.sleep(sec)
        osc.send_message("/input/" + axis, 0.0)

    def turn(err):
        # 1.0 未満の入力では回らない（実測）ので、常に 1.0 で回して時間で角度を決める
        hold("LookHorizontal", 1.0 if err > 0 else -1.0, abs(err) / v["turn_deg_per_sec"])

    def settled_pose():
        # ログは 1 秒刻み。動き終えた秒より後の記録でないと、動く前の位置を読んでしまう
        return fresh_pose(dt.datetime.now().replace(microsecond=0))

    def walk(points):
        for i, (tx, ty, tz) in enumerate(points):
            tolerance = route.get("final_tolerance", 0.5) if i == len(points) - 1 else route.get("tolerance", 1.5)
            for _ in range(25):
                _, x, y, z, yaw = settled_pose()
                dist = math.hypot(tx - x, tz - z)
                err = angle_diff(math.degrees(math.atan2(tx - x, tz - z)), yaw)
                log(f"  -> ({tx},{tz}) pos=({x:.1f},{y:.1f},{z:.1f}) yaw={yaw:.0f} dist={dist:.1f} err={err:.0f}")
                if dist < tolerance and abs(ty - y) < 1.5:
                    break
                if abs(err) > 10:
                    turn(err)
                    time.sleep(0.2)
                if abs(err) < 60:
                    hold("Vertical", 1.0, min(dist / v["walk_m_per_sec"], 1.5))
            else:
                raise UserError(f"経由地点 ({tx}, {tz}) に着けませんでした（引っかかっている可能性があります）")

    def face(target, tolerance=5):
        for _ in range(10):
            err = angle_diff(target, settled_pose()[4])
            log(f"  向き合わせ {target}° err={err:.0f}")
            if abs(err) < tolerance:
                return
            if abs(err) < 20:
                # OSC の回転は短く押すと効かない（3° ほどは回せない）ので、小さいずれはマウスで視線を動かして合わせる
                desktop_input(dx=round(err / v["mouse_deg_per_unit"]))
            else:
                turn(err)

    def set_canvas(step):
        """配信用画面を 4 アングルにする。キーは押すたびに切り替わるので、毎回画面で 4 アングルになったかを確かめてから押す。
        簡易版ならモード切替キーで 4 アングルになる。モード切替キーで変わらなければオフなので、表示キーを押してからもう一度試す"""
        if step["canvas"] != "quad":
            raise UserError(f"配信用画面のモード {step['canvas']} には対応していません（quad のみ）")
        last = None
        for _ in range(5):
            quad = canvas_is_quad(screenshot(c))
            log(f"  配信用画面: {'4 アングル' if quad else '4 アングルではない'}")
            if quad:
                return
            last = step["toggle"] if last == step["mode"] else step["mode"]
            desktop_input(keys=last)
            time.sleep(2.5)  # 切り替わって描画されるまで待たないと、まだ前の状態に見えて押しすぎる
        raise UserError("配信用画面を 4 アングルにできませんでした（Streamer Mode がオンか確認してください）")

    def open_menu(points):
        """Esc でメニューを開き、[vrchat] の points（ボタンの座標の名前）を順に押す。
        メニューやカメラが開いたままだと押す画面がずれるので、先に Esc で閉じきってから開く
        （カメラが開いているときの Esc は、メニューを開かずにカメラを閉じる）"""
        for _ in range(3):
            mode = ui_mode(vrchat_frame(c))
            if mode is None:
                break
            log(f"  {'メニュー' if mode == 'menu' else 'カメラなど'}が開いたままなので Esc で閉じる")
            desktop_input(keys="esc")
            time.sleep(1.5)
        else:
            raise UserError("メニューやカメラを閉じられませんでした")
        desktop_input(keys="esc")
        time.sleep(2)
        if ui_mode(vrchat_frame(c)) != "menu":
            raise UserError("Esc でメニューが開きませんでした")
        for name in points:
            click_menu(c, v[name], name)

    def open_stream_camera(step):
        """ストリームカメラを開いて Spout に流す。OSC ではカメラを開けない（モードの値が変わるだけ）し、
        位置も指定できない（Pose は読み取り専用）ので、クイックメニューのカメラのタブから開く。カメラは開いたときの
        視線の先に出るので、立ち位置と向きをそろえてから呼ぶ"""
        osc.send_message("/usercamera/Mode", 0)  # 開いていれば閉じる（毎回同じ位置に開き直す）
        time.sleep(1)
        open_menu(["menu_camera_tab", "menu_stream_camera"])
        osc.send_message("/usercamera/Zoom", float(step.get("zoom", 45)))
        osc.send_message("/usercamera/Streaming", True)
        # カメラのマスクの「UI 表示」。メニューからでも変えられるが、ページをめくる必要があるので OSC で送る
        osc.send_message("/usercamera/ShowUIInCamera", bool(step.get("show_ui", False)))
        time.sleep(2)

    def sub_pose():
        return fresh_sub_pose(dt.datetime.now().replace(microsecond=0))

    def stand_up():
        """伏せ・しゃがみを立ちに戻す。C（しゃがみ）と Z（伏せ）は押すたびに切り替わるので、頭の高さを見ながら押す"""
        for _ in range(6):
            ratio = sub_pose()[2]
            log(f"  姿勢 頭の高さ {ratio:.2f}")
            if ratio >= v.get("stand_ratio", 0.85):
                return
            desktop_input(keys="z" if ratio < v.get("prone_ratio", 0.45) else "c")
            time.sleep(1.5)
        raise UserError("立った姿勢に戻せませんでした")

    def look(target, tolerance=1.5):
        """上下の視線を target 度（上が +）に合わせる。マウスを上に動かすと上を向く"""
        for _ in range(10):
            err = target - sub_pose()[1]
            log(f"  上下の視線 {target}° err={err:.1f}")
            if abs(err) < tolerance:
                return
            desktop_input(dy=-round(err / v["mouse_pitch_deg_per_unit"]))
        raise UserError("上下の視線を合わせられませんでした")

    done_path = ROOT / "route_done.json"
    done = load(done_path) if done_path.exists() else {}
    here = join_key()

    c = obs()
    if any("canvas" in step for step in route["steps"]):
        # 配信用画面の状態は録画シーンの画で見分ける
        ensure_scene(c)
        time.sleep(4)  # シーンを切り替えた直後はキャプチャが真っ白

    for step in route["steps"]:
        log(f"ステップ: {step.get('note', step)}")
        if "wait_pose" in step:
            # ワールドが入室時のダイアログに自動で答えると、位置がログに出始める
            fresh_pose(dt.datetime.now().replace(microsecond=0), timeout=step["wait_pose"])
        elif "canvas" in step:
            set_canvas(step)
        elif "stream_camera" in step:
            open_stream_camera(step)
        elif "close_camera" in step:
            # カメラが開いているとマウスはカメラのカーソルを動かし、視線や向きを合わせられないので先に閉じる
            osc.send_message("/usercamera/Mode", 0)
            time.sleep(1)
        elif "walk" in step:
            walk(step["walk"])
        elif "menu" in step:
            open_menu(step["menu"])
            # 押した後にメニューが閉じることもあるので、まだ開いているときだけ Esc で閉じる
            if step.get("close", True) and ui_mode(vrchat_frame(c)) == "menu":
                desktop_input(keys="esc")
                time.sleep(1)
        elif "stand" in step:
            stand_up()
            # 伏せなどの once のキーは、立ちに戻したので次はまた押す
            if done:
                done.clear()
                save(done_path, done)
        elif "look" in step:
            look(step["look"], step.get("tolerance", 1.5))
        elif "face" in step:
            face(step["face"], step.get("tolerance", 5))
        elif "aim_from_floor" in step:
            # 視線の上下はログに出ないので、一度真下（そこで止まる）に向けてから決まった量だけ上げる
            desktop_input(dy=3000)
            desktop_input(dy=-step["aim_from_floor"])
        elif "click" in step:
            desktop_input(click=True)
            time.sleep(1)
        elif "keys" in step:
            # once: 押すたびに切り替わるキー（伏せるなど）は、同じ入室のあいだ 1 回だけ押す（録画をやり直しても戻らないように）
            if step.get("once") and done.get(step["keys"]) == here:
                log("  この入室ではもう押したので飛ばす")
                continue
            desktop_input(keys=step["keys"])
            time.sleep(step.get("then_wait", 1))
            if step.get("once"):
                done[step["keys"]] = here
                save(done_path, done)
    return route.get("name", world_id)


# ---------- bot から呼ぶコマンド ----------

def cmd_start(p):
    location = p.get("location")
    if location and not LOCATION_PATTERN.match(location):
        raise UserError("インスタンスの形式が不正です")
    if LATEST.exists() and load(Path(load(LATEST)["dir"]) / "session.json")["state"] == "recording":
        raise UserError("すでに録画中です")
    if not vrchat_running():
        raise UserError("VRChat が起動していません（先に「サブアカウントで入る」を押してください）")
    if hang := vrchat_hang():
        raise UserError(f"{hang}。「🖥️ サブアカウントで入る」で起動し直してから、もう一度押してください")
    here = current_location()
    if not here:
        raise UserError("VRChat がまだインスタンスに入っていません")
    if location and here != location:
        raise UserError("サブアカウントが別のインスタンスにいます（最新の「サブアカウントで入る」を押してください）")

    c = obs()
    if c.get_record_status().output_active:
        raise UserError("OBS がすでに録画中です")

    world_id = here.split(":")[0]
    moved = osc_move(world_id)
    ensure_scene(c)
    c.start_record()

    sdir = OUT / dt.datetime.now().strftime("%Y%m%d-%H%M%S")
    sdir.mkdir(parents=True)
    session = {"state": "recording", "event": str(p.get("event", ""))[:80], "location": here,
               "started": dt.datetime.now().isoformat(timespec="seconds"),
               "marks": [], "record_file": None, "clips": [], "error": None}
    save(sdir / "session.json", session)
    save(LATEST, {"dir": str(sdir)})
    log(f"録画開始 {sdir.name} {here}")
    return {"session": sdir.name, "moved": moved}


def spout_senders(c, source):
    """OBS の Spout の取り込みから見える送り手（VRChat のストリームカメラが Spout に流していれば出る）"""
    items = c.send("GetInputPropertiesListPropertyItems", {"inputName": source, "propertyName": "spoutsenders"}, raw=True)
    return [i["itemValue"] for i in items.get("propertyItems", []) if i.get("itemValue") != "usefirstavailablesender"]


def cmd_radio(p):
    """エンジニア集会アフターラジオの準備。サブアカウントをラジオブースへワープさせ（ワールドがすりガラス・配信中の表示・
    マイクゾーンをオンにする）、ストリームカメラを開いて Spout に流し、OBS をラジオのシーンにする。配信は始めない"""
    location = p.get("location")
    if location and not LOCATION_PATTERN.match(location):
        raise UserError("インスタンスの形式が不正です")
    if LATEST.exists() and load(Path(load(LATEST)["dir"]) / "session.json")["state"] == "recording":
        raise UserError("LT を録画中です（録画を終えてから押してください）")
    if not vrchat_running():
        raise UserError("VRChat が起動していません（先に「サブアカウントで入る」を押してください）")
    if hang := vrchat_hang():
        raise UserError(f"{hang}。「🖥️ サブアカウントで入る」で起動し直してから、もう一度押してください")
    here = current_location()
    if not here:
        raise UserError("VRChat がまだインスタンスに入っていません")
    if location and here != location:
        raise UserError("サブアカウントが別のインスタンスにいます（最新の「サブアカウントで入る」を押してください）")

    r = CFG["radio"]
    c = obs()
    if c.get_record_status().output_active:
        raise UserError("OBS が録画中です")
    moved = osc_move(here.split(":")[0], "radio_routes")
    if not moved:
        raise UserError("このワールドのラジオ準備の手順が登録されていません")

    # VRChat を起動し直すと、OBS の Spout の取り込みがつながったままにならないので、つなぎ直す
    c.set_current_program_scene(r["scene"])
    sender = c.get_input_settings(r["spout_source"]).input_settings.get("spoutsenders", "")
    c.set_input_settings(r["spout_source"], {"spoutsenders": ""}, True)
    time.sleep(1)
    c.set_input_settings(r["spout_source"], {"spoutsenders": sender}, True)
    if not spout_senders(c, r["spout_source"]):
        raise UserError("ストリームカメラの映像が OBS に届いていません（VRChat でカメラが開いたか確認してください）")
    log(f"ラジオ準備 {moved} {here}")
    return {"moved": moved, "scene": r["scene"]}


def cmd_standby(p):
    """ゆにSub を待機場所へ戻す（役割がないとき）。ワープして、立った姿勢・決まった向き・上下の視線にそろえる"""
    location = p.get("location")
    if location and not LOCATION_PATTERN.match(location):
        raise UserError("インスタンスの形式が不正です")
    if LATEST.exists() and load(Path(load(LATEST)["dir"]) / "session.json")["state"] == "recording":
        raise UserError("LT を録画中です（録画を終えてから押してください）")
    if not vrchat_running():
        raise UserError("VRChat が起動していません（先に「サブアカウントで入る」を押してください）")
    if hang := vrchat_hang():
        raise UserError(f"{hang}。「🖥️ サブアカウントで入る」で起動し直してから、もう一度押してください")
    here = current_location()
    if not here:
        raise UserError("VRChat がまだインスタンスに入っていません")
    if location and here != location:
        raise UserError("サブアカウントが別のインスタンスにいます（最新の「サブアカウントで入る」を押してください）")

    moved = osc_move(here.split(":")[0], "standby_routes")
    if not moved:
        raise UserError("このワールドの待機場所の手順が登録されていません")
    log(f"待機 {moved} {here}")
    return {"moved": moved}


def cmd_pedestal(p):
    """VRC グループ（エンジニア集会）のペデスタルを出す。設置場所へワープし、姿勢と視線をそろえてから、
    メニューのグループのページの丸 3 つのアイコンで出す"""
    location = p.get("location")
    if location and not LOCATION_PATTERN.match(location):
        raise UserError("インスタンスの形式が不正です")
    if LATEST.exists() and load(Path(load(LATEST)["dir"]) / "session.json")["state"] == "recording":
        raise UserError("LT を録画中です（録画を終えてから押してください）")
    if not vrchat_running():
        raise UserError("VRChat が起動していません（先に「サブアカウントで入る」を押してください）")
    if hang := vrchat_hang():
        raise UserError(f"{hang}。「🖥️ サブアカウントで入る」で起動し直してから、もう一度押してください")
    here = current_location()
    if not here:
        raise UserError("VRChat がまだインスタンスに入っていません")
    if location and here != location:
        raise UserError("サブアカウントが別のインスタンスにいます（最新の「サブアカウントで入る」を押してください）")

    moved = osc_move(here.split(":")[0], "pedestal_routes")
    if not moved:
        raise UserError("このワールドのペデスタルの手順が登録されていません")
    log(f"ペデスタル {moved} {here}")
    return {"moved": moved}


def show_quad_canvas(c):
    """ゆにSub の配信用画面（Streamer Mode）を、LT 録画と同じ 4 アングルにする。状態は VRChat の画面のシーンの画で見る。
    キーは押すたびに切り替わるので、毎回画面を見てから押す。オフ（HUD が見える）なら表示キー、既定の表示（大きな画面 +
    右下の小窓）ならモード切替キー、メニューが開いていれば Esc"""
    from PIL import Image
    live = CFG["live"]
    ensure_scene(c)
    time.sleep(4)  # シーンを切り替えた直後はキャプチャが真っ白
    for _ in range(6):
        frame = vrchat_frame(c)
        if ui_mode(frame) == "menu":
            key = "esc"
        elif hud_visible(frame):
            key = live["canvas_toggle"]
        elif not canvas_is_quad(Image.fromarray(frame)):
            key = live["canvas_mode"]
        else:
            return
        log(f"  配信用画面: {key} を押す")
        desktop_input(keys=key)
        time.sleep(2.5)  # 切り替わって描画されるまで待たないと、まだ前の状態に見えて押しすぎる
    raise UserError("配信用画面を 4 アングルにできませんでした（Streamer Mode がオンか確認してください）")


def pane_crop(name, aspect=None):
    """4 アングル（1920x1080 のキャプチャ）から 1 枠を切り出す OBS のクロップ。name は [edit.panes] の名前（slide など）。
    aspect を渡すと、枠の中央をその縦横比で切る（edit_clip の pane() と同じ切り方）"""
    return cell_crop(CFG["edit"]["panes"][name], aspect)


def cell_crop(cell, aspect=None):
    """4 アングルの枠（tl・tr・bl・br）を切り出す OBS のクロップ"""
    px, py = PANE_OFFSET[cell]
    w, h = W // 2, H // 2
    inner = round(h * aspect) if aspect else w
    left = px * w + (w - inner) // 2
    return {"cropLeft": left, "cropRight": W - left - inner, "cropTop": py * h, "cropBottom": H - (py * h + h)}


def place(c, scene, source, transform):
    """scene に source を置き（無ければ足す）、位置・大きさ・クロップを決める。重なりは呼んだ順（後のものが上）"""
    try:
        item_id = c.get_scene_item_id(scene, source).scene_item_id
    except Exception:
        item_id = c.create_scene_item(scene, source, True).scene_item_id
    c.set_scene_item_transform(scene, item_id, {
        "alignment": 5, "boundsType": "OBS_BOUNDS_STRETCH", "boundsAlignment": 0,
        "cropLeft": 0, "cropRight": 0, "cropTop": 0, "cropBottom": 0, **transform})
    c.set_scene_item_enabled(scene, item_id, True)
    c.set_scene_item_index(scene, item_id, len(c.get_scene_item_list(scene).scene_items) - 1)


def ensure_input(c, scene, name, kind, settings):
    """入力が無ければ scene に作り、あれば設定を書き換える"""
    if name in [i["inputName"] for i in c.get_input_list().inputs]:
        c.set_input_settings(name, settings, True)
    else:
        c.create_input(scene, name, kind, settings, True)


def build_live_scene(c, title):
    """OBS に、編集した LT 動画の本編と同じレイアウトの配信用シーンを作る（毎回、今の設定で置き直す）。
    4 アングルの配信用画面から、スライド（[edit.panes] slide）を左上の大きな領域に、登壇者（speaker）を右下に置き、
    右の帯にロゴと QR（X と Discord を交互）、下の帯に配信のタイトルを重ねる。スライドには動画と同じ色補正を掛ける
    （フィルタはソースごとなので、スライドだけ入れ子のシーンにして、そのシーンに掛ける）"""
    live = CFG["live"]
    scene, slide_scene = live["scene"], f"{live['scene']} スライド"
    rec = CFG["obs"]["scene"]
    items = c.get_scene_item_list(rec).scene_items
    capture = next((i["sourceName"] for i in items if i.get("inputKind") == "game_capture"), None)
    audio = next((i["sourceName"] for i in items if i.get("inputKind") == "wasapi_process_output_capture"), None)
    if not capture:
        raise UserError(f"OBS のシーン「{rec}」に VRChat の画面のキャプチャがありません")
    names = [s["sceneName"] for s in c.get_scene_list().scenes]
    for name in (slide_scene, scene):
        if name not in names:
            c.create_scene(name)
            log(f"OBS にシーン「{name}」を作成")

    # 下の帯（タイトルと集会名）は配信ごとに描き直す
    work = OUT / "live"
    work.mkdir(exist_ok=True)
    make_bar(work, title, CFG["edit"]["event_name"])

    place(c, slide_scene, capture, {"positionX": 0, "positionY": 0, "boundsWidth": W, "boundsHeight": H,
                                    **pane_crop("slide")})
    if lut := CFG["edit"].get("slide_lut"):
        lut_settings = {"image_path": str(ASSETS / lut), "clut_amount": 1.0}
        if "スライドの色補正" in [f["filterName"] for f in c.get_source_filter_list(slide_scene).filters]:
            c.set_source_filter_settings(slide_scene, "スライドの色補正", lut_settings, True)
            # 前の配信で会場の引きに切り替えたまま終わっていれば、色補正が切れている
            c.set_source_filter_enabled(slide_scene, "スライドの色補正", True)
        else:
            c.create_source_filter(slide_scene, "スライドの色補正", "clut_filter", lut_settings)

    ensure_input(c, scene, f"{scene} 下の帯", "image_source", {"file": str(work / "bar.png")})
    ensure_input(c, scene, f"{scene} 右の帯", "slideshow_v2", {
        "files": [{"value": str(ASSETS / n), "hidden": False, "selected": False} for n in ("side_x.png", "side_discord.png")],
        "slide_time": CFG["edit"]["qr_switch_sec"] * 1000, "transition": "cut", "use_custom_size": f"{W - MAIN_W}x{SPEAKER_Y}",
        "playback_behavior": "always_play", "playback_mode": "loop", "slide_mode": "mode_auto"})
    place(c, scene, slide_scene, {"positionX": 0, "positionY": 0, "boundsWidth": MAIN_W, "boundsHeight": MAIN_H})
    place(c, scene, capture, {"positionX": MAIN_W, "positionY": SPEAKER_Y, "boundsWidth": W - MAIN_W,
                              "boundsHeight": H - SPEAKER_Y, **pane_crop("speaker", (W - MAIN_W) / (H - SPEAKER_Y))})
    place(c, scene, f"{scene} 下の帯", {"positionX": 0, "positionY": 0, "boundsWidth": W, "boundsHeight": H})
    place(c, scene, f"{scene} 右の帯", {"positionX": MAIN_W, "positionY": 0, "boundsWidth": W - MAIN_W,
                                       "boundsHeight": SPEAKER_Y})
    if audio:
        place(c, scene, audio, {"positionX": 0, "positionY": 0, "boundsWidth": 1, "boundsHeight": 1})
    c.set_current_program_scene(scene)
    return scene


def cmd_live(p):
    """ゆにSub を LT 録画と同じ位置（ひな壇の前）にワープさせて配信用画面を 4 アングルにし、OBS に LT 動画の本編と同じレイアウトのシーンを組んで、集会のチャンネルに
    限定公開のライブ枠を作り、OBS を配信用のプロファイルに切り替えて配信先をその配信キーにし、配信を始める。
    映像が YouTube に届いたら、枠をライブに切り替える。
    （枠の自動開始は、映像が届いても 3 分近くライブにならなかったので使わない。2026-12-03 に試した）

    いつものプロファイルは YouTube のアカウント連携で配信していて、連携があると OBS は「配信の管理」で枠を選ぶまで
    配信を始めない（WebSocket から配信先を変えても連携は外れない）。そのため連携のない配信用のプロファイルを使う"""
    title = str(p.get("title", "")).strip()[:100]
    if not title:
        raise UserError("タイトルがありません")
    if "<" in title or ">" in title:
        raise UserError("タイトルに < と > は使えません（YouTube が受け付けません）")
    g = gateway()
    if g is None:
        raise UserError(f"{GATEWAY_FILE.name} が無いので配信できません")
    if not vrchat_running():
        raise UserError("VRChat が起動していません（先に「サブアカウントで入る」を押してください）")
    if hang := vrchat_hang():
        raise UserError(f"{hang}。「🖥️ サブアカウントで入る」で起動し直してから、もう一度押してください")
    here = current_location()
    if not here:
        raise UserError("VRChat がまだインスタンスに入っていません")
    c = obs()
    if c.get_stream_status().output_active:
        raise UserError("OBS がすでに配信中です")
    profile = CFG["live"]["profile"]
    profiles = c.get_profile_list()
    if profile not in profiles.profiles:
        raise UserError(f"OBS に配信用のプロファイル「{profile}」がありません（YouTube のアカウント連携のないプロファイルを作ってください）")
    # 画を整えてから枠を作る（整えられなかったときに空の枠を残さない）。終わったら元のシーンに戻す
    prev_scene = c.get_current_program_scene().current_program_scene_name
    # LT 録画と同じ手順（routes）で、ひな壇の前にワープして同じ構図にする。ラジオ準備のあとはストリームカメラが
    # 開いていて視線やキーがカメラに取られるので、先に閉じる。手順の無いワールドでは、配信用画面だけ整える
    from pythonosc.udp_client import SimpleUDPClient
    SimpleUDPClient("127.0.0.1", CFG["vrchat"]["osc_port"]).send_message("/usercamera/Mode", 0)
    time.sleep(1)
    moved = osc_move(here.split(":")[0])
    show_quad_canvas(c)
    scene = build_live_scene(c, title)

    stream = live_stream(g)
    info = stream["cdn"]["ingestionInfo"]
    now = dt.datetime.now(dt.timezone.utc).isoformat(timespec="seconds").replace("+00:00", "Z")
    b = yt_json(g, "POST", "/youtube/v3/liveBroadcasts?part=snippet,status,contentDetails", {
        "snippet": {"title": title, "description": str(p.get("description", ""))[:500], "scheduledStartTime": now},
        "status": {"privacyStatus": CFG["live"]["privacy"], "selfDeclaredMadeForKids": False},
        # プレビュー（モニターストリーム）を切ると、テストを挟まずにライブへ切り替えられる
        "contentDetails": {"enableAutoStart": False, "enableAutoStop": True,
                           "monitorStream": {"enableMonitorStream": False}},
    }, "ライブ枠の作成")
    yt_json(g, "POST", f"/youtube/v3/liveBroadcasts/bind?id={b['id']}&part=id&streamId={stream['id']}", None,
            "配信キーとの紐付け")

    # 終わったら元のプロファイルに戻せるよう覚えておく（配信先は配信用のプロファイルにだけ書くので、いつもの設定は変わらない）
    save(LIVE, {"video_id": b["id"], "title": title, "started": dt.datetime.now().isoformat(timespec="seconds"),
                "prev_profile": profiles.current_profile_name, "prev_scene": prev_scene,
                # 配信はスライドを大きく出して始まり、右上のセルは LT 録画の手順が押したアングル
                "view": "slide", "angle": route_angle(here.split(":")[0]) if moved else None})
    if profiles.current_profile_name != profile:
        c.set_current_profile(profile)
    c.set_stream_service_settings("rtmp_custom", {"server": info["ingestionAddress"], "key": info["streamName"]})
    c.start_stream()
    # OBS は始められないとき（設定が足りない・ダイアログが開いているなど）も黙って何もしないので、始まったかを確かめる
    deadline = time.time() + 15
    while not c.get_stream_status().output_active:
        if time.time() > deadline:
            restore_profile(c)
            raise UserError("OBS が配信を始めませんでした（録画 PC の OBS にダイアログが出ていないか確かめてください）")
        time.sleep(1)
    log(f"配信開始 {b['id']} {scene} {moved or 'ワープなし'}")

    # 映像が YouTube に届いたら、枠をライブに切り替え、ライブになるのを待って結果を返す。
    # 届かないうちは切り替えられないので、待ちきれなければ配信は続けたまま、状態だけ返す
    deadline = time.time() + CFG["live"]["wait_live"]
    while stream_status(g, stream["id"]) != "active":
        if time.time() > deadline:
            return {"video_id": b["id"], "scene": scene, "state": "noData", "view": "slide", "angle": load(LIVE).get("angle")}
        time.sleep(3)
    yt_json(g, "POST", f"/youtube/v3/liveBroadcasts/transition?broadcastStatus=live&id={b['id']}&part=status", None,
            "ライブへの切り替え")
    state = None
    deadline = time.time() + 30
    while time.time() < deadline:
        state = broadcast_status(g, b["id"])
        if state == "live":
            break
        time.sleep(3)
    return {"video_id": b["id"], "scene": scene, "state": state, "view": "slide", "angle": load(LIVE).get("angle")}


def live_cells():
    """配信中に大きな領域に出せる枠。slide はスライド（[edit.panes] の slide）、camera は数字キーでアングルを切り替えられる右上のセル"""
    return {"slide": CFG["edit"]["panes"]["slide"], "camera": CFG["live"]["camera_cell"]}


def route_angle(world_id):
    """LT 録画の手順（routes）が最後に押すアングルの数字キー。配信を始めたときに右上のセルに出ているアングル"""
    keys = [s["keys"] for s in CFG.get("routes", {}).get(world_id, {}).get("steps", []) if s.get("keys", "").isdigit()]
    return int(keys[-1]) if keys else None


def cmd_liveview(p):
    """配信中に、シーン「ライブ配信」の大きな領域に出す 4 アングルの枠を切り替える（view: スライド⇔右上のセル）か、
    右上のセルに出すアングルを数字キーで切り替える（angle: 1 スライドのアップ・2 会場の引き・3 手持ちカメラ）。
    大きな領域は入れ子のシーン「ライブ配信 スライド」なので、その中のキャプチャのクロップを変える。
    スライドの色補正（色あせを直す LUT）は、ほかの画に掛けると色が変わるので、スライドのときだけ掛ける。
    今の view と angle は live.json に控えて返す（Bot がボタンの色に使う）"""
    view, angle = p.get("view"), p.get("angle")
    if view is not None and view not in live_cells():
        raise UserError("切り替え先が不正です")
    if angle is not None and angle not in CFG["live"]["angles"]:
        raise UserError("アングルが不正です")
    if view is None and angle is None:
        raise UserError("切り替え先がありません")
    c = obs()
    live = load(LIVE) if LIVE.exists() else {}
    if angle is not None:
        if not vrchat_running():
            raise UserError("VRChat が起動していません")
        desktop_input(keys=str(angle))
        live["angle"] = angle
    if view is None:
        save(LIVE, live)
        log(f"ライブ配信の右上のセル アングル {angle}")
        return {"view": live.get("view", "slide"), "angle": angle}
    slide_scene = f"{CFG['live']['scene']} スライド"
    if slide_scene not in [s["sceneName"] for s in c.get_scene_list().scenes]:
        raise UserError("ライブ配信のシーンがありません（先に「🔴 配信開始」を押してください）")
    capture = next((i for i in c.get_scene_item_list(slide_scene).scene_items if i.get("inputKind") == "game_capture"), None)
    if not capture:
        raise UserError(f"OBS のシーン「{slide_scene}」に VRChat の画面のキャプチャがありません")
    c.set_scene_item_transform(slide_scene, capture["sceneItemId"], cell_crop(live_cells()[view]))
    if "スライドの色補正" in [f["filterName"] for f in c.get_source_filter_list(slide_scene).filters]:
        c.set_source_filter_enabled(slide_scene, "スライドの色補正", view == "slide")
    live["view"] = view
    save(LIVE, live)
    log(f"ライブ配信の画面 {view}")
    return {"view": view, "angle": live.get("angle")}


def cmd_endlive(p):
    c = obs()
    st = c.get_stream_status()
    if not st.output_active:
        raise UserError("OBS は配信していません")
    live = load(LIVE) if LIVE.exists() else {}
    # 映像を止める前に枠を終了する（先に止めると、YouTube は映像が途切れたものとしてしばらく枠を開けたまま待つ）。
    # すでに終わっている・ライブにならなかった枠は終了できないので、そのときは映像を止めるだけにする
    g = gateway()
    if g and live.get("video_id") and broadcast_status(g, live["video_id"]) in ("live", "liveStarting"):
        yt_json(g, "POST", f"/youtube/v3/liveBroadcasts/transition?broadcastStatus=complete&id={live['video_id']}&part=status",
                None, "枠の終了")
    c.stop_stream()
    # 配信が止まりきるまではプロファイルを変えられないので、止まるのを待ってから戻す
    deadline = time.time() + 30
    while c.get_stream_status().output_active and time.time() < deadline:
        time.sleep(1)
    live = restore_profile(c)
    log(f"配信終了 {live.get('video_id')}")
    return {"video_id": live.get("video_id"), "duration": fmt(st.output_duration / 1000)}


def restore_profile(c):
    """配信を始める前のプロファイルとシーンに戻し、live.json を返す"""
    live = load(LIVE) if LIVE.exists() else {}
    if prev := live.pop("prev_profile", None):
        if c.get_profile_list().current_profile_name != prev:
            c.set_current_profile(prev)
    if prev_scene := live.pop("prev_scene", None):
        c.set_current_program_scene(prev_scene)
    save(LIVE, live)
    return live


def cmd_mark(p):
    for key in ("lt_id", "title"):
        if not isinstance(p.get(key), str) or not p[key].strip():
            raise UserError(f"{key} がありません")
    policy = p.get("archive_policy")
    if policy not in ARCHIVE_POLICIES:
        raise UserError("archive_policy が不正です")
    sdir, s = recording_session()
    c = obs()
    t = record_seconds(c)
    mark = {"t": round(t, 2), "lt_id": p["lt_id"][:40], "title": p["title"][:100],
            "speaker": str(p.get("speaker", ""))[:50], "archive_policy": policy}
    s["marks"].append(mark)
    save(sdir / "session.json", s)
    try:
        c.send("CreateRecordChapter", {"chapterName": f"{mark['title']} / {mark['speaker']}"})
    except Exception:
        pass  # チャプターは補助。区切りの正は session.json の時刻
    log(f"mark {fmt(t)} {mark['title']}")
    return {"index": len(s["marks"]), "t": fmt(t)}


def cmd_end(p):
    sdir, s = recording_session()
    t = record_seconds(obs())
    s["marks"].append({"t": round(t, 2), "lt_id": None})
    save(sdir / "session.json", s)
    return {"t": fmt(t)}


def cmd_stop(p):
    sdir, s = recording_session()
    c = obs()
    dur = record_seconds(c)
    res = c.stop_record()
    s.update(state="processing", record_file=res.output_path, duration=round(dur, 2))
    save(sdir / "session.json", s)
    log(f"録画停止 {res.output_path}")
    return {"session": sdir.name, "duration": fmt(dur), "lts": sum(1 for m in s["marks"] if m.get("lt_id"))}


def cmd_status(p):
    sdir, s = latest_session()
    return {"session": sdir.name, "state": s["state"], "event": s["event"], "error": s.get("error"),
            "vrchat_hang": vrchat_hang(),
            "marks": [{"t": fmt(m["t"]), "lt_id": m.get("lt_id"), "title": m.get("title")} for m in s["marks"]],
            "clips": [{**{k: c.get(k) for k in ("lt_id", "title", "speaker", "archive_policy", "video_id", "privacy",
                                                 "skipped")},
                       "file": Path(c["file"]).name if c.get("file") else None}
                      for c in s.get("clips", [])]}


BOT_COMMANDS = {"start": cmd_start, "radio": cmd_radio, "standby": cmd_standby, "pedestal": cmd_pedestal, "mark": cmd_mark, "end": cmd_end,
                "stop": cmd_stop, "status": cmd_status, "live": cmd_live, "endlive": cmd_endlive,
                "liveview": cmd_liveview}


# ---------- 編集 ----------
# 過去の LT 動画（YouTube の @engineer-meetup）と同じ作りにする。
#   オープニング: ロゴ → 日付カード（音は LT 直前の会場の音）
#   本編: スライドを大きく。右の帯にロゴ・QR（X と Discord を交互）・登壇者カメラ、下の帯に LT タイトルと登壇者名
#   エンディング: 会場の引きの画をぼかした背景に「ご視聴ありがとうございました」と YouTube の終了画面の枠、エンディング曲
# スライドの色補正・音のリミッター・終了画面の枠は、エンジニア集会のメンバーが作った engineer-meetup-archive を参考にした
# 録画は配信用画面の 4 アングル。どの枠を何に使うかは config.toml の [edit] panes で決める。

ASSETS = ROOT / "assets"
W, H = 1920, 1080
MAIN_W, MAIN_H = 1576, 888       # スライドを置く左上の領域。右と下は白い帯
SPEAKER_Y = 639                  # 右の帯のうち、ここから下が登壇者カメラ
PANE_OFFSET = {"tl": (0, 0), "tr": (1, 0), "bl": (0, 1), "br": (1, 1)}


def fmt(t):
    return f"{int(t // 3600)}:{int(t % 3600 // 60):02d}:{int(t % 60):02d}"


def safe(name):
    return re.sub(r'[\\/:*?"<>|]', "_", name)[:60]


def pane(name):
    """4 アングルの録画から 1 枠を切り出す ffmpeg のフィルタ"""
    px, py = PANE_OFFSET[CFG["edit"]["panes"][name]]
    return f"crop=iw/2:ih/2:{px}*iw/2:{py}*ih/2"


def slide_pane():
    """スライドの枠を切り出して色を直すフィルタ。直接撮ったスライドは sRGB のガンマが二重に掛かって白っぽく色あせるので、
    ワールド内のスクリーンの色に合わせる 1D LUT（engineer-meetup-archive の slide_color.cube）を掛ける。
    ffmpeg は ASSETS をカレントにして動かすので、ファイル名だけで指定できる"""
    lut = CFG["edit"].get("slide_lut")
    return pane("slide") + (f",format=gbrp,lut1d=file={lut}" if lut else "")


def font(size, weight="Black"):
    from PIL import ImageFont
    f = ImageFont.truetype(str(ASSETS / "NotoSansJP-VF.ttf"), size)
    names = {n.decode() if isinstance(n, bytes) else n: n for n in f.get_variation_names()}
    f.set_variation_by_name(names[weight])
    return f


def outlined(draw, center, lines, size, stroke, max_width):
    """白い文字に黒いふち（タイトル・日付カードの書式）。幅に収まるまで文字を小さくする"""
    while True:
        f = font(size)
        if max(draw.textlength(line, font=f) for line in lines) <= max_width or size <= 24:
            break
        size -= 2
    line_h = size * 1.2
    top = center[1] - line_h * len(lines) / 2
    for i, line in enumerate(lines):
        draw.text((center[0], top + line_h * (i + 0.5)), line, font=f, anchor="mm",
                  fill="white", stroke_width=stroke, stroke_fill="black")


BREAK_AFTER = set(" 　、。・：:／/」』）)ーをにのはがでとへもや")


def split_title(title, f, draw, max_width):
    """1 行に収まらないタイトルを、左右の幅がそろう位置で 2 行に分ける（区切りやすい文字の後ろを優先）"""
    if draw.textlength(title, font=f) <= max_width:
        return [title]
    cands = [i for i in range(1, len(title)) if title[i - 1] in BREAK_AFTER] or list(range(1, len(title)))
    best = min(cands, key=lambda i: max(draw.textlength(title[:i].strip(), font=f),
                                        draw.textlength(title[i:].strip(), font=f)))
    return [title[:best].strip(), title[best:].strip()]


def make_cards(work, event, date):
    from PIL import Image, ImageDraw
    logo = Image.open(ASSETS / "logo_tate.png").convert("RGBA")
    lw = 882
    logo = logo.resize((lw, round(logo.height * lw / logo.width)), Image.LANCZOS)
    card = Image.new("RGBA", (W, H), "white")
    card.alpha_composite(logo, ((W - lw) // 2, (H - logo.height) // 2))
    card.convert("RGB").save(work / "card_logo.png")

    card = Image.new("RGB", (W, H), "white")
    outlined(ImageDraw.Draw(card), (W / 2, H / 2), [event, date], 160, 11, 1700)
    card.save(work / "card_date.png")


# YouTube の終了画面の要素を置く枠（engineer-meetup-archive と同じ配置）。Studio では要素を (52,137)-(1888,915) の内側にしか
# 置けず、チャンネル登録は直径 300 で大きさを変えられないので、動画 2 つと登録ボタンを横一列に並べる
END_SCREEN_VIDEOS = [(100, 330, 740, 690), (1180, 330, 1820, 690)]
END_SCREEN_SUBSCRIBE = (960, 510, 150)   # 中心と半径


def make_ending_overlay(work):
    """エンディングに重ねる絵（透過）。「ご視聴ありがとうございました」と、終了画面の要素を置く枠、左下にロゴ"""
    from PIL import Image, ImageDraw
    im = Image.new("RGBA", (W, H), (0, 0, 0, 90))
    d = ImageDraw.Draw(im)
    outlined(d, (W / 2, 175), ["ご視聴ありがとうございました"], 84, 8, 1800)
    frame = dict(fill=(255, 255, 255, 40), outline=(255, 255, 255, 230), width=5)
    for box in END_SCREEN_VIDEOS:
        d.rounded_rectangle(box, 18, **frame)
    cx, cy, r = END_SCREEN_SUBSCRIBE
    d.ellipse((cx - r, cy - r, cx + r, cy + r), **frame)
    logo = Image.open(ASSETS / "logo_tate.png").convert("RGBA")
    logo = logo.resize((round(logo.width * 200 / logo.height), 200), Image.LANCZOS)
    plate = Image.new("RGBA", (logo.width + 40, logo.height + 30), (0, 0, 0, 0))
    ImageDraw.Draw(plate).rounded_rectangle((0, 0, plate.width - 1, plate.height - 1), 20, fill=(255, 255, 255, 235))
    plate.alpha_composite(logo, (20, 15))
    im.alpha_composite(plate, (60, H - plate.height - 50))
    im.save(work / "ending.png")


def make_bar(work, title, speaker):
    """本編に重ねる下の帯（LT タイトルと登壇者名）。帯以外は透明"""
    from PIL import Image, ImageDraw
    bar = Image.new("RGBA", (W, H), (0, 0, 0, 0))
    d = ImageDraw.Draw(bar)
    d.rectangle([0, MAIN_H, MAIN_W, H], fill="white")
    cy = (MAIN_H + H) / 2
    lines = split_title(title, font(64), d, 1050)
    outlined(d, (560, cy), lines, 64 if len(lines) == 1 else 60, 5, 1080)
    size = 52
    while size > 24 and d.textlength(speaker, font=font(size, "Medium")) > 400:
        size -= 2
    d.text((1370, cy), speaker, font=font(size, "Medium"), anchor="mm", fill="black")
    bar.save(work / "bar.png")


def loudness(src, start=None, dur=None):
    """平均ラウドネス（LUFS）。音量をそろえるのに使う"""
    cut = ["-ss", f"{start:.2f}", "-t", f"{dur:.2f}"] if start is not None else []
    r = subprocess.run(["ffmpeg", "-hide_banner", "-nostats", *cut, "-i", str(src), "-vn",
                        "-af", "loudnorm=print_format=json", "-f", "null", "-"],
                       capture_output=True, text=True, encoding="utf-8", errors="replace")
    m = re.search(r'"input_i"\s*:\s*"(-?[\d.]+|-inf)"', r.stderr)
    return float(m.group(1)) if m and m.group(1) != "-inf" else None


def gain_to(target, measured):
    return 0.0 if measured is None else max(-15.0, min(20.0, target - measured))


ENCODERS = {
    "nvenc": ["-c:v", "h264_nvenc", "-preset", "p5", "-cq", "{q}"],
    "x264": ["-c:v", "libx264", "-preset", "veryfast", "-crf", "{q}"],
}
_nvenc_ok = None


def render(args, out, duration):
    """ffmpeg で 1 区間を書き出す。全区間を同じ形式にそろえ、最後に再エンコードせずにつなぐ"""
    global _nvenc_ok
    e = CFG["edit"]
    tail = ["-t", f"{duration:.3f}", "-r", str(e["fps"]), "-pix_fmt", "yuv420p",
            "-c:a", "aac", "-b:a", "192k", "-ar", "48000", "-ac", "2"]
    order = ["x264"] if _nvenc_ok is False or e.get("encoder") == "x264" else ["nvenc", "x264"]
    for name in order:
        enc = [a.format(q=e["cq"]) for a in ENCODERS[name]]
        r = subprocess.run(["ffmpeg", "-hide_banner", "-loglevel", "error", "-y", *args, *enc, *tail, str(out)],
                           capture_output=True, text=True, encoding="utf-8", errors="replace", cwd=ASSETS)
        if r.returncode == 0:
            return
        if name == "nvenc":
            _nvenc_ok = False
            log("NVENC が使えないので libx264 に切り替え")
    raise RuntimeError(f"書き出しに失敗しました: {out.name}: {r.stderr.strip()[-300:]}")


def edit_clip(src, rec_end, lt_start, lt_end, title, speaker, event, date, out):
    """1 本の LT を、オープニング・本編・エンディングの 3 区間に書き出してつなぐ"""
    e = CFG["edit"]
    work = out.with_suffix("")
    work.mkdir(exist_ok=True)
    make_cards(work, event, date)
    make_bar(work, title, speaker)
    make_ending_overlay(work)
    # 音量をそろえたあと、ピークを -2dB で抑える（AAC にすると少し上に出るので余裕をみる）
    limiter = "alimiter=limit=0.79:level=false"
    gain = gain_to(e["loudness"], loudness(src, lt_start, lt_end - lt_start))
    music = ASSETS / e["ending_music"]
    music_gain = gain_to(e["ending_music_loudness"], loudness(music))

    # オープニング: カードの裏で LT 直前の会場の音（司会の紹介など）を流す
    intro, card1 = e["intro_sec"], e["intro_logo_sec"]
    pre = min(intro, lt_start)
    audio_in = (["-ss", f"{lt_start - pre:.2f}", "-t", f"{pre:.2f}", "-i", str(src)] if pre > 0.1
                else ["-f", "lavfi", "-t", "1", "-i", "anullsrc=r=48000:cl=stereo"])
    render(["-loop", "1", "-t", f"{card1}", "-i", str(work / "card_logo.png"),
            "-loop", "1", "-t", f"{intro - card1}", "-i", str(work / "card_date.png"),
            *audio_in,
            "-filter_complex",
            f"[0:v]fade=in:0:d=0.5:color=white,fade=out:st={card1 - 0.4}:d=0.4:color=white,setsar=1[a];"
            f"[1:v]fade=in:0:d=0.4:color=white,setsar=1[b];[a][b]concat=n=2:v=1[v];"
            f"[2:a]volume={gain:.2f}dB,{limiter},adelay={int((intro - pre) * 1000)}:all=1,afade=in:0:d=1,apad[au]",
            "-map", "[v]", "-map", "[au]"], work / "1_intro.mp4", intro)

    # 本編
    q = e["qr_switch_sec"]
    main_sec = lt_end - lt_start
    render(["-ss", f"{lt_start:.2f}", "-t", f"{main_sec:.2f}", "-i", str(src),
            "-loop", "1", "-i", str(work / "bar.png"),
            "-loop", "1", "-i", str(ASSETS / "side_x.png"),
            "-loop", "1", "-i", str(ASSETS / "side_discord.png"),
            "-filter_complex",
            f"[0:v]split=2[s][p];"
            f"[s]{slide_pane()},scale={MAIN_W}:{MAIN_H}:flags=lanczos,format=yuv420p[slide];"
            f"[p]{pane('speaker')},crop=ih*{W - MAIN_W}/{H - SPEAKER_Y}:ih,"
            f"scale={W - MAIN_W}:{H - SPEAKER_Y}:flags=lanczos[spk];"
            f"color=black:s={W}x{H}:r={e['fps']}[bg];"
            f"[bg][slide]overlay=0:0:shortest=1[v1];[v1][spk]overlay={MAIN_W}:{SPEAKER_Y}[v2];[v2][1:v]overlay=0:0[v3];"
            f"[v3][2:v]overlay={MAIN_W}:0:enable='lt(mod(t,{2 * q}),{q})'[v4];"
            f"[v4][3:v]overlay={MAIN_W}:0:enable='gte(mod(t,{2 * q}),{q})',fade=in:0:d=0.5[v];"
            f"[0:a]volume={gain:.2f}dB,{limiter},afade=in:0:d=0.3,afade=out:st={max(0, main_sec - 0.5):.2f}:d=0.5[au]",
            "-map", "[v]", "-map", "[au]"], work / "2_main.mp4", main_sec)

    # エンディング: 区切りのあとの会場（拍手・記念撮影）をぼかした背景に、YouTube の終了画面の枠を重ね、エンディング曲を流す。
    # 録画が足りなければ最後の画で止める
    end_sec = e["ending_sec"]
    avail = max(0.5, min(end_sec, rec_end - lt_end))
    render(["-ss", f"{min(lt_end, rec_end - avail):.2f}", "-t", f"{avail:.2f}", "-i", str(src), "-i", str(music),
            "-loop", "1", "-i", str(work / "ending.png"),
            "-filter_complex",
            f"[0:v]{pane('wide')},scale=480:270,gblur=sigma=7,scale={W}:{H}:flags=bicubic,"
            f"tpad=stop_mode=clone:stop_duration={end_sec}[bg];"
            f"[bg][2:v]overlay=0:0:shortest=1,fade=in:0:d=0.7,fade=out:st={end_sec - 1.5}:d=1.5[v];"
            f"[0:a]volume={gain - e['ending_venue_duck']:.2f}dB,apad[venue];"
            f"[1:a]volume={music_gain:.2f}dB,afade=in:0:d=2[m];"
            f"[venue][m]amix=inputs=2:duration=longest:normalize=0,afade=out:st={end_sec - 3}:d=3[au]",
            "-map", "[v]", "-map", "[au]"], work / "3_ending.mp4", end_sec)

    parts = work / "parts.txt"
    parts.write_text("".join(f"file '{p}.mp4'\n" for p in ("1_intro", "2_main", "3_ending")), encoding="utf-8")
    tmp = out.with_name(out.stem + ".part.mp4")
    r = subprocess.run(["ffmpeg", "-hide_banner", "-loglevel", "error", "-y", "-f", "concat", "-safe", "0",
                        "-i", str(parts), "-c", "copy", "-movflags", "+faststart", str(tmp)],
                       capture_output=True, text=True, encoding="utf-8", errors="replace")
    if r.returncode != 0:
        tmp.unlink(missing_ok=True)
        raise RuntimeError(f"つなぎ合わせに失敗しました: {r.stderr.strip()[-300:]}")
    tmp.replace(out)
    for p in work.iterdir():
        p.unlink()
    work.rmdir()


def grab(src, at, vf):
    from PIL import Image
    r = subprocess.run(["ffmpeg", "-hide_banner", "-loglevel", "error", "-ss", f"{at:.2f}", "-i", str(src),
                        "-frames:v", "1", "-vf", vf, "-f", "image2pipe", "-vcodec", "png", "-"],
                       capture_output=True, cwd=ASSETS)
    return Image.open(io.BytesIO(r.stdout)) if r.returncode == 0 and r.stdout else None


def make_thumbs(src, start, end, title, out):
    """過去の LT 動画のサムネイル（手作り）に寄せたたたき台を 2 案作る（thumbgen.py）。
    A: 白地にオレンジの帯 + 切り抜いたアバター + タイトル（アップロードに使う） / B: スライドを背景に"""
    import thumbgen
    from PIL import Image
    e = CFG["edit"]
    os.environ.setdefault("U2NET_HOME", str(ROOT / "models"))
    n = e["thumb_candidates"]
    times = [start + 10 + (end - start - 20) * (i + 0.5) / n for i in range(n)]
    frames = [f for t in times if (f := grab(src, t, pane("speaker")))]
    avatar = None
    try:
        from rembg import new_session, remove
        session = new_session(e["thumb_model"])
        avatar = thumbgen.best_cutout(frames, [remove(f.convert("RGB"), session=session) for f in frames])
    except Exception as ex:
        log(f"アバターの切り抜きに失敗（アバターなしで作ります）: {ex}")
    slide = grab(src, start + e["thumb_at"], slide_pane())
    logo = Image.open(ASSETS / "logo_tate.png").convert("RGBA")
    fp = str(ASSETS / "NotoSansJP-VF.ttf")
    thumbgen.compose("A", title, avatar, slide, logo, fp).save(out, quality=92)
    if slide:
        thumbgen.compose("B", title, avatar, slide, logo, fp).save(out.with_name(out.stem + "_B.jpg"), quality=92)


def process(sdir, s):
    e = CFG["edit"]
    src = s["record_file"]
    if not src or not Path(src).exists():
        raise RuntimeError("録画ファイルが見つかりません")
    event = e.get("event_name") or s["event"]
    date = s["started"][:10].replace("-", "/")
    marks, rec_end = s["marks"], s["duration"]
    old = {c["lt_id"]: c for c in s.get("clips", [])}
    clips = []
    for i, m in enumerate(marks):
        if not m.get("lt_id"):
            continue
        start = max(0, m["t"] - e["pad_before"])
        end = min(rec_end, (marks[i + 1]["t"] if i + 1 < len(marks) else rec_end) + e["pad_after"])
        clip = old.get(m["lt_id"]) or {k: m[k] for k in ("lt_id", "title", "speaker", "archive_policy")}
        clip.update(start=start, end=end)
        clips.append(clip)
        if m["archive_policy"] == "none":
            continue  # 公開しない LT は切り出さない
        if end - start < e["min_sec"]:
            clip["skipped"] = f"短すぎる（{end - start:.0f}秒）"
            continue
        out = sdir / f"{len(clips):02d}_{safe(m['title'])}.mp4"
        if not out.exists():
            log(f"編集 {m['title']} {fmt(start)}-{fmt(end)}")
            edit_clip(src, rec_end, start, end, m["title"], m["speaker"], event, date, out)
        thumb = out.with_suffix(".jpg")
        if not thumb.exists():
            log(f"サムネイル {m['title']}")
            make_thumbs(src, start, end, m["title"], thumb)
        # 手でアップロードするとき用に、タイトル・説明欄・タグを書き出しておく（テンプレートを変えたら次の pipeline で書き直す）
        meta = video_meta(clip, s)
        out.with_suffix(".txt").write_text(
            f"{meta['title']}\n\n{meta['description']}\n\nタグ: {','.join(meta['tags'])}\n", encoding="utf-8-sig")
        clip.update(file=str(out), thumb=str(thumb))
    s["clips"] = clips


# ---------- YouTube ----------
# 集会のチャンネルの認可は youtube-gateway が持ち、録画 PC には置かない。
# 呼び出し先とトークンは youtube-gateway.toml（リポジトリに入れない）に書く。

GATEWAY_FILE = ROOT / "youtube-gateway.toml"
CHUNK = 16 << 20  # 再開可能なアップロードの 1 回分（ゲートウェイは 32MB まで受ける）
RETRY_STATUS = (0, 500, 502, 503, 504)  # 0 は繋がらなかったとき


def gateway():
    """youtube-gateway の設定。置いていなければ None（アップロードせずに編集までで止める）"""
    if not GATEWAY_FILE.exists():
        return None
    g = tomllib.loads(GATEWAY_FILE.read_text(encoding="utf-8"))
    missing = [k for k in ("url", "token", "account") if not g.get(k)]
    if missing:
        raise RuntimeError(f"{GATEWAY_FILE.name} に {', '.join(missing)} がありません")
    return g


class _NoRedirect(urllib.request.HTTPRedirectHandler):
    # 再開可能なアップロードの途中は 308 が返る。リダイレクトとして追わずにそのまま受け取る
    def redirect_request(self, *args, **kwargs):
        return None


def yt_call(g, method, path, body=None, headers=None):
    """youtube-gateway を呼び、(ステータス, ヘッダー, 本文) を返す。繋がらなければステータス 0。
    path は https://www.googleapis.com より後ろ（/youtube/v3/… か /upload/youtube/v3/…）か、URL そのもの"""
    url = path if path.startswith("http") else f"{g['url'].rstrip('/')}/youtube/{g['account']}{path}"
    req = urllib.request.Request(url, method=method, data=body,
                                 headers={**(headers or {}), "Authorization": f"Bearer {g['token']}"})
    try:
        with urllib.request.build_opener(_NoRedirect).open(req, timeout=300) as r:
            return r.status, r.headers, r.read()
    except urllib.error.HTTPError as e:
        return e.code, e.headers, e.read()
    except OSError as e:
        return 0, {}, str(e).encode()


def yt_error(what, status, body):
    return RuntimeError(f"{what}に失敗 ({status}): {body[:300].decode(errors='replace')}")


def received(headers):
    """308 の Range（bytes=0-N）から、次に送る位置"""
    r = headers.get("Range")
    return int(r.rsplit("-", 1)[1]) + 1 if r else 0


def upload_video(g, file, body):
    """再開可能なアップロードで動画を送り、動画 ID を返す。途中で切れたら届いた所から続ける"""
    size = Path(file).stat().st_size
    status, h, res = yt_call(
        g, "POST", "/upload/youtube/v3/videos?uploadType=resumable&part=snippet,status",
        json.dumps(body).encode(),
        {"Content-Type": "application/json; charset=UTF-8", "X-Upload-Content-Type": "video/mp4",
         "X-Upload-Content-Length": str(size)})
    if status != 200 or not h.get("Location"):
        raise yt_error("アップロードの開始", status, res)
    # Location はゲートウェイの上のパス（/youtube/<アカウント>/upload/…&upload_id=…）に書き換えられて返る
    session, offset, failures = g["url"].rstrip("/") + h["Location"], 0, 0
    with open(file, "rb") as f:
        while True:
            f.seek(offset)
            chunk = f.read(CHUNK)
            status, h, res = yt_call(g, "PUT", session, chunk,
                                     {"Content-Range": f"bytes {offset}-{offset + len(chunk) - 1}/{size}"})
            if status in RETRY_STATUS and failures < 5:
                failures += 1
                log(f"アップロードが途切れたので、届いた所から送り直します ({status})")
                time.sleep(5 * 2 ** failures)
                # どこまで届いたかを聞き直す
                status, h, res = yt_call(g, "PUT", session, b"", {"Content-Range": f"bytes */{size}"})
                if status in RETRY_STATUS:
                    continue
            if status in (200, 201):
                return json.loads(res)["id"]
            if status != 308:
                raise yt_error("アップロード", status, res)
            offset = received(h)


def set_thumbnail(g, video_id, thumb):
    ctype = "image/png" if str(thumb).lower().endswith(".png") else "image/jpeg"
    status, _, res = yt_call(g, "POST", f"/upload/youtube/v3/thumbnails/set?videoId={video_id}",
                             Path(thumb).read_bytes(), {"Content-Type": ctype})
    if status != 200:
        raise yt_error("サムネイルの設定", status, res)


def yt_json(g, method, path, body, what):
    """JSON を送って JSON を受け取る呼び出し（ライブ配信の API）"""
    data = json.dumps(body).encode() if body is not None else None
    status, _, res = yt_call(g, method, path, data, {"Content-Type": "application/json"} if data else None)
    if status == 403 and b"insufficient" in res.lower():
        raise UserError(f"{what}に失敗しました。youtube-gateway の集会のアカウントにライブ配信の権限（youtube スコープ）がありません")
    if status not in (200, 204):
        raise yt_error(what, status, res)
    return json.loads(res) if res else {}


def stream_status(g, stream_id):
    """配信キーに映像が届いているか（active なら届いている）"""
    items = yt_json(g, "GET", f"/youtube/v3/liveStreams?part=status&id={stream_id}", None, "配信キーの状態の確認").get("items")
    return items[0]["status"]["streamStatus"] if items else None


def broadcast_status(g, video_id):
    """枠の状態（ready・testing・liveStarting・live・complete など）"""
    items = yt_json(g, "GET", f"/youtube/v3/liveBroadcasts?part=status&id={video_id}", None, "枠の状態の確認").get("items")
    return items[0]["status"]["lifeCycleStatus"] if items else None


def live_stream(g):
    """OBS に設定する配信キー（liveStream）。[live] stream_title の名前のものを使い回し、無ければ作る"""
    name = CFG["live"]["stream_title"]
    res = yt_json(g, "GET", "/youtube/v3/liveStreams?part=id,snippet,cdn&mine=true&maxResults=50", None, "配信キーの確認")
    for item in res.get("items", []):
        if item["snippet"]["title"] == name:
            return item
    log(f"配信キー「{name}」を作成")
    return yt_json(g, "POST", "/youtube/v3/liveStreams?part=snippet,cdn,contentDetails", {
        "snippet": {"title": name},
        "cdn": {"ingestionType": "rtmp", "resolution": "variable", "frameRate": "variable"},
        "contentDetails": {"isReusable": True},
    }, "配信キーの作成")


def channel_name(g):
    """ゲートウェイが認可しているチャンネルの名前（設定の確かめ用）"""
    status, _, res = yt_call(g, "GET", "/youtube/v3/channels?part=snippet&mine=true")
    if status != 200:
        raise yt_error("チャンネルの読み込み", status, res)
    return ", ".join(c["snippet"]["title"] for c in json.loads(res).get("items", []))


def video_meta(c, s):
    """過去の動画と同じタイトル・説明欄。チャプターの LT 開始はオープニングの長さ"""
    y = CFG["youtube"]
    day = dt.date.fromisoformat(s["started"][:10])
    ctx = {"title": c["title"], "speaker": c["speaker"], "event": CFG["edit"].get("event_name") or s["event"],
           "date": f"{day:%Y/%m/%d}", "date_ja": f"{day:%Y年%m月%d日}",
           "chapter": f"0:{CFG['edit']['intro_sec']:02d}"}
    return {"title": y["title_template"].format(**ctx)[:100], "description": y["description_template"].format(**ctx),
            "tags": y.get("tags", [])}


def upload(sdir, s):
    y = CFG["youtube"]
    targets = [c for c in s["clips"] if c.get("file") and not c.get("video_id")]
    if not targets:
        return
    g = gateway()
    for c in targets:
        body = {
            "snippet": {**video_meta(c, s), "categoryId": y["category"]},
            "status": {"privacyStatus": y["privacy"], "selfDeclaredMadeForKids": False},
        }
        log(f"アップロード {body['snippet']['title']}")
        video_id = upload_video(g, c["file"], body)
        c.update(video_id=video_id, privacy=y["privacy"])
        save(sdir / "session.json", s)
        try:
            set_thumbnail(g, video_id, c["thumb"])
        except Exception as ex:
            log(f"サムネ設定に失敗: {ex}")


def cmd_pipeline(a):
    sdir = Path(a.session) if a.session else latest_session()[0]
    s = load(sdir / "session.json")
    try:
        s.update(state="processing", error=None)
        save(sdir / "session.json", s)
        process(sdir, s)
        save(sdir / "session.json", s)
        if not CFG["youtube"].get("auto_upload") or gateway() is None:
            # API の監査が通るまでは編集までで止める（未審査のプロジェクトからアップした動画は非公開にロックされ、
            # あとから公開に切り替えられない）。auto_upload を有効にしたあと pipeline をもう一度流せばアップロードだけ進む
            s["state"] = "edited"
            log(f"自動アップロードが無効か {GATEWAY_FILE.name} がないので、アップロードせずに終了")
        else:
            s["state"] = "uploading"
            save(sdir / "session.json", s)
            upload(sdir, s)
            s["state"] = "done"
    except Exception as ex:
        s.update(state="error", error=str(ex)[:500])
        log(traceback.format_exc())
    save(sdir / "session.json", s)


def cmd_youtube_check(a):
    g = gateway()
    if g is None:
        sys.exit(f"{GATEWAY_FILE} を置いてください（youtube-gateway の URL・トークン・アカウント）")
    print(f"アップロード先のチャンネル: {channel_name(g)}")


def main():
    OUT.mkdir(parents=True, exist_ok=True)
    if len(sys.argv) >= 2 and sys.argv[1] in BOT_COMMANDS:
        verb = sys.argv[1]
        # 返事は SSH 越しにコンソールの文字コードを通るので、日本語も \uXXXX にして ASCII だけで返す
        try:
            payload = json.loads(base64.urlsafe_b64decode(sys.argv[2] + "==").decode("utf-8")) if len(sys.argv) > 2 else {}
            if not isinstance(payload, dict):
                raise UserError("引数が不正です")
            print(json.dumps({"ok": True, **BOT_COMMANDS[verb](payload)}))
        except UserError as ex:
            print(json.dumps({"ok": False, "error": str(ex)}))
            sys.exit(1)
        except Exception as ex:
            log(traceback.format_exc())
            print(json.dumps({"ok": False, "error": f"{type(ex).__name__}: {ex}"[:300]}))
            sys.exit(1)
        return

    p = argparse.ArgumentParser(prog="lt.py")
    sp = p.add_subparsers(dest="cmd", required=True)
    sp.add_parser("pipeline").add_argument("session", nargs="?")
    sp.add_parser("move").add_argument("world", nargs="?")
    sp.add_parser("youtube-check")
    a = p.parse_args()
    if a.cmd == "move":
        world = a.world or (current_location() or "").split(":")[0]
        try:
            print(osc_move(world) or f"OSC ルートが未登録です: {world}")
        except UserError as ex:
            sys.exit(str(ex))
    else:
        {"pipeline": cmd_pipeline, "youtube-check": cmd_youtube_check}[a.cmd](a)


if __name__ == "__main__":
    main()
