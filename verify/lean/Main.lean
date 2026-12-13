import CustomId
import InstanceName
import XAnnounce

open CustomId

/-!
TS の実装と突き合わせるための実行ファイル。1 行ずつ読んで 1 行ずつ答える。

- `customid parse`: 行を customId とみなし、キーと引数をタブ区切りで返す
- `customid build`: 行を「キー<TAB>引数<TAB>…」とみなし、`buildCustomId` が受け付けるなら `ok`、
  上限超えなら `too-long`、分解で元に戻らないなら `no-roundtrip`
- `customid instance`: 行を VRChat の location とみなし、`instanceNameOf` を返す
- `customid x <テンプレートのファイル>`: 行を「時期<TAB>名前<TAB>X アカウント<TAB>タイトル」とみなし、
  X の告知文を返す（改行は U+0001 にする）。X アカウントが空なら未登録
-/

def render (p : Parsed) : String :=
  "\t".intercalate (String.ofList p.key :: p.args.map String.ofList)

def xAnswer (template : List Char) (line : String) : String :=
  match splitOn '\t' line.toList with
  | [whenText, name, account, title] =>
    let speaker := XAnnounce.speakerLabel name (if account.isEmpty then none else some account)
    let text := XAnnounce.build (XAnnounce.compose template whenText speaker) title
    String.ofList (text.map fun c => if c = '\n' then Char.ofNat 1 else c)
  | _ => "bad-input"

def answer (mode : String) (template : List Char) (line : String) : String :=
  match mode with
  | "build" =>
    match splitOn '\t' line.toList with
    | key :: args =>
      match build key args with
      | none => "too-long"
      | some _ => if roundTrips? key args then "ok" else "no-roundtrip"
    | [] => "no-roundtrip"
  | "instance" => String.ofList (instanceNameOf line.toList)
  | "x" => xAnswer template line
  | _ => render (parse line.toList)

partial def loop (mode : String) (template : List Char) (stdin stdout : IO.FS.Stream) : IO Unit := do
  let line ← stdin.getLine
  if line.isEmpty then return
  stdout.putStrLn (answer mode template (String.ofList (line.toList.filter (· != '\n'))))
  loop mode template stdin stdout

def main (argv : List String) : IO Unit := do
  let mode := argv.headD "parse"
  let template : List Char ← match argv with
    | [_, path] => do
      let text ← IO.FS.readFile path
      pure text.toList
    | _ => pure []
  loop mode template (← IO.getStdin) (← IO.getStdout)
