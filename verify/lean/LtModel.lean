/-!
# LT の応募：枠・状態・告知

`features/lt/` の次の操作を、レコードを書き換える手順として書き直す。

| 操作 | TS |
|---|---|
| `create` | `lt-apply.ts`（応募） |
| `schedule` | `lt-schedule.ts` の `applySchedule`（運営が日程を確定・変更） |
| `unschedule` | `lt-schedule.ts` の `handleLtUnscheduleButton`（確定の取り消し） |
| `ready` | `announce-image.ts` の `buildAnnounceImage`（告知画像ができた） |
| `begin` / `post` / `commit` | `announce.ts` の `announceLt`（告知） |

`announceLt` は、最初に読んだレコード（`entry`）をもとに媒体ごとに `await` で投稿し、
最後にまとめて書き戻す。投稿を待っている間は別の操作が割り込めるので、
告知を「開始」「1 媒体の投稿」「書き戻し」の 3 つに分けて、間に何が入ってもよいことにする。
ほかの操作は、確かめてから書き込むまでの間に `await` がないので 1 手で書く。

`done`（登壇完了）と `cancelled`（取り下げ）に移す操作はコードにないので、モデルにもない
（本番のデータにも 1 件もない）。
-/

namespace LtModel

inductive Status where
  | applied | scheduled | ready | announced | done | cancelled
  deriving DecidableEq, Repr

inductive Target where
  | x | discord | vrchat
  deriving DecidableEq, Repr

abbrev Id := Nat
abbrev Date := Nat

structure Entry where
  isProd : Bool
  status : Status
  eventDate : Option Date
  /-- `announce[target].ref` が入っている媒体 -/
  posted : List Target
  deriving DecidableEq, Repr

/-- `lt-schedule.ts` の `scheduledStatus` -/
def scheduledStatus : Status → Status
  | .applied | .cancelled => .scheduled
  | st => st

/-- その日の枠を使っているか（`entriesOnDate` の条件） -/
def occupies (d : Date) (b : Bool) : Option Entry → Bool
  | some e => e.eventDate == some d && e.isProd == b && e.status != .cancelled
  | none => false

def StatusOk (st : Status) : Prop := st ≠ .done ∧ st ≠ .cancelled

theorem count_split {ids : List Id} (hnd : ids.Nodup) {i : Id} (hi : i ∈ ids) (p : Id → Bool) :
    (ids.filter p).length = (ids.filter (fun j => j != i && p j)).length + (if p i then 1 else 0) := by
  induction ids with
  | nil => simp at hi
  | cons a as ih =>
    rw [List.nodup_cons] at hnd
    obtain ⟨ha, hnd⟩ := hnd
    by_cases hai : a = i
    · subst hai
      have hc : as.filter (fun j => j != a && p j) = as.filter p :=
        List.filter_congr (fun x hx => by
          have : x ≠ a := fun e => ha (e ▸ hx)
          simp [this])
      cases hp : p a <;> simp [hc, hp]
    · have hi' : i ∈ as := by
        rcases List.mem_cons.mp hi with h | h
        · exact absurd h.symm hai
        · exact h
      have := ih hnd hi'
      cases hp : p a <;> simp [hp, hai] <;> omega

/-! ## いまのコード -/

/-- 告知の途中。`snap` は告知を始めたときに読んだレコード -/
structure Job where
  id : Id
  snap : Entry
  targets : List Target
  done : List Target
  deriving DecidableEq, Repr

structure State where
  entry : Id → Option Entry
  /-- 応募の一覧（`ltStore.list()` の順） -/
  ids : List Id
  jobs : List Job
  /-- 実際に外へ投稿した記録（応募・媒体・文面に使った開催日） -/
  log : List (Id × Target × Option Date)

def State.init : State := ⟨fun _ => none, [], [], []⟩

def upd (s : State) (i : Id) (e : Entry) : State :=
  { s with entry := fun j => if j = i then some e else s.entry j }

@[simp] theorem upd_entry (s : State) (i j : Id) (e : Entry) :
    (upd s i e).entry j = if j = i then some e else s.entry j := rfl
@[simp] theorem upd_ids (s : State) (i : Id) (e : Entry) : (upd s i e).ids = s.ids := rfl
@[simp] theorem upd_jobs (s : State) (i : Id) (e : Entry) : (upd s i e).jobs = s.jobs := rfl

/-- 同じ開催日の枠を争うほかの応募の数（`competitorsOn`） -/
def competitors (s : State) (i : Id) (d : Date) (b : Bool) : Nat :=
  (s.ids.filter (fun j => j != i && occupies d b (s.entry j))).length

inductive Action where
  | create (i : Id) (isProd : Bool)
  | schedule (i : Id) (d : Date)
  | unschedule (i : Id)
  | ready (i : Id)
  /-- `checked` は直前に `missingForAnnounce` を確かめたか（週次は確かめる、確認ボタンは確かめない） -/
  | begin (i : Id) (targets : List Target) (checked : Bool)
  /-- `n` 番目の告知で、媒体 `t` への投稿が成功する（失敗は何も変えないので書かない） -/
  | post (n : Nat) (t : Target)
  | commit (n : Nat)
  deriving DecidableEq, Repr

/-- 1 つの操作。受け付けないとき（TS では例外や拒否の返信）は `none` -/
def exec (k : Nat) : Action → State → Option State
  | .create i b, s =>
    match s.entry i with
    | some _ => none
    | none => some { upd s i ⟨b, .applied, none, []⟩ with ids := s.ids ++ [i] }
  | .schedule i d, s =>
    match s.entry i with
    | none => none
    | some e =>
      if competitors s i d e.isProd < k then
        some (upd s i { e with eventDate := some d, status := scheduledStatus e.status })
      else none
  | .unschedule i, s =>
    match s.entry i with
    | some e =>
      if e.eventDate.isSome then some (upd s i { e with eventDate := none, status := .applied })
      else none
    | none => none
  | .ready i, s =>
    match s.entry i with
    | some e =>
      if e.eventDate.isSome then
        some (upd s i { e with status := if e.status = .scheduled then .ready else e.status })
      else none
    | none => none
  | .begin i ts checked, s =>
    match s.entry i with
    | some e =>
      if checked && e.eventDate.isNone then none
      else some { s with jobs := s.jobs ++ [⟨i, e, ts, []⟩] }
    | none => none
  | .post n t, s =>
    match s.jobs[n]? with
    | some j =>
      if t ∈ j.targets ∧ t ∉ j.snap.posted ∧ t ∉ j.done then
        some { s with
          jobs := s.jobs.set n { j with done := j.done ++ [t] }
          log := s.log ++ [(j.id, t, j.snap.eventDate)] }
      else none
    | none => none
  | .commit n, s =>
    match s.jobs[n]? with
    | some j =>
      match s.entry j.id with
      | some e =>
        -- 最初に読んだレコードの announce と status をもとに書き戻す（いまの announceLt）
        let posted := j.snap.posted ++ j.done
        let st := if !posted.isEmpty && j.snap.status != .done && j.snap.status != .cancelled
          then .announced else j.snap.status
        some (upd { s with jobs := s.jobs.eraseIdx n } j.id { e with posted := posted, status := st })
      | none => none
    | none => none

inductive Reachable (k : Nat) : State → Prop
  | init : Reachable k State.init
  | step {s s' : State} (a : Action) : Reachable k s → exec k a s = some s' → Reachable k s'

def runFrom (k : Nat) : State → List Action → Option State
  | s, [] => some s
  | s, a :: as => (exec k a s).bind (runFrom k · as)

theorem reachable_runFrom {k : Nat} {s s' : State} {as : List Action}
    (hs : Reachable k s) (h : runFrom k s as = some s') : Reachable k s' := by
  induction as generalizing s with
  | nil => simp [runFrom] at h; exact h ▸ hs
  | cons a as ih =>
    simp only [runFrom] at h
    cases he : exec k a s with
    | none => simp [he] at h
    | some s₁ => rw [he] at h; exact ih (Reachable.step a hs he) h

/-- 開催日 `d`、本番かどうか `b` の枠を使っている応募の数 -/
def used (s : State) (d : Date) (b : Bool) : Nat :=
  (s.ids.filter (fun i => occupies d b (s.entry i))).length

structure Inv (k : Nat) (s : State) : Prop where
  nodup : s.ids.Nodup
  dom : ∀ i, (s.entry i).isSome ↔ i ∈ s.ids
  status : ∀ i e, s.entry i = some e → StatusOk e.status
  snap : ∀ j ∈ s.jobs, StatusOk j.snap.status
  slots : ∀ d b, used s d b ≤ k

/-- 応募 `i` だけを書き換えたときの枠の数え方。`i` 以外の分（`r`）は変わらない -/
theorem used_upd {s : State} (hnd : s.ids.Nodup) {i : Id} (hi : i ∈ s.ids) (e : Entry)
    (d : Date) (b : Bool) :
    used (upd s i e) d b = competitors s i d b + (if occupies d b (some e) then 1 else 0) ∧
    used s d b = competitors s i d b + (if occupies d b (s.entry i) then 1 else 0) := by
  constructor
  · have h := count_split hnd hi (fun j => occupies d b ((upd s i e).entry j))
    have hc : s.ids.filter (fun j => j != i && occupies d b ((upd s i e).entry j))
        = s.ids.filter (fun j => j != i && occupies d b (s.entry j)) :=
      List.filter_congr (fun j _ => by by_cases hj : j = i <;> simp [hj])
    unfold used competitors
    simp only [upd_ids] at h ⊢
    rw [h, hc]
    simp
  · exact count_split hnd hi (fun j => occupies d b (s.entry j))

/-- 書き換えた後の `i` が、前より多くの枠を使わないなら、上限は守られる -/
theorem slots_upd {k : Nat} {s : State} (h : Inv k s) {i : Id} (hi : i ∈ s.ids) (e : Entry)
    (hle : ∀ d b, occupies d b (some e) = true → occupies d b (s.entry i) = true) :
    ∀ d b, used (upd s i e) d b ≤ k := by
  intro d b
  obtain ⟨h1, h2⟩ := used_upd h.nodup hi e d b
  have := h.slots d b
  have hb := hle d b
  cases hn : occupies d b (some e) <;> cases ho : occupies d b (s.entry i) <;> simp_all <;> omega

theorem Inv.init (k : Nat) : Inv k State.init where
  nodup := List.nodup_nil
  dom := by simp [State.init]
  status := by simp [State.init]
  snap := by simp [State.init]
  slots := by simp [used, State.init]

/-- 既にある応募 `i` を、状態が `done`/`cancelled` でないレコードに書き換えても `Inv` は崩れない
（枠の数え方が増えないことは別に示す） -/
theorem Inv.upd {k : Nat} {s : State} (h : Inv k s) {i : Id} (hi : i ∈ s.ids) (e : Entry)
    (hok : StatusOk e.status)
    (hle : ∀ d b, occupies d b (some e) = true → occupies d b (s.entry i) = true) :
    Inv k (upd s i e) where
  nodup := h.nodup
  dom := by
    intro j
    by_cases hj : j = i
    · subst hj; simp [hi]
    · simp [hj, h.dom j]
  status := by
    intro j e' hj
    by_cases hji : j = i
    · simp [hji] at hj; subst hj; exact hok
    · simp [hji] at hj; exact h.status j e' hj
  snap := h.snap
  slots := slots_upd h hi e hle

theorem Inv.step {k : Nat} {s s' : State} {a : Action} (h : Inv k s) (he : exec k a s = some s') :
    Inv k s' := by
  cases a with
  | create i b =>
    simp only [exec] at he
    split at he
    · contradiction
    · rename_i hnone
      cases he
      have hni : i ∉ s.ids := fun hm => by simpa [hnone] using (h.dom i).mpr hm
      refine ⟨?_, ?_, ?_, ?_, ?_⟩
      · exact List.nodup_append.mpr ⟨h.nodup, List.nodup_cons.mpr ⟨by simp, List.nodup_nil⟩,
          fun x hx y hy => by simp at hy; subst hy; exact fun e => hni (e ▸ hx)⟩
      · intro j
        by_cases hj : j = i
        · simp [hj]
        · simp [hj, h.dom j]
      · intro j e hj
        by_cases hji : j = i
        · simp [hji] at hj; subst hj; simp [StatusOk]
        · simp [hji] at hj; exact h.status j e hj
      · exact h.snap
      · intro d c
        have hk := h.slots d c
        unfold used at *
        simp only [upd_entry, List.filter_append, List.length_append]
        have hc : s.ids.filter (fun j => occupies d c (if j = i then some ⟨b, .applied, none, []⟩
            else s.entry j)) = s.ids.filter (fun j => occupies d c (s.entry j)) :=
          List.filter_congr (fun j hj => by
            have : j ≠ i := fun e => hni (e ▸ hj)
            simp [this])
        rw [hc]
        have h0 : ([i].filter (fun j => occupies d c (if j = i then some ⟨b, .applied, none, []⟩
            else s.entry j))).length = 0 := by simp [occupies]
        omega
  | schedule i d =>
    simp only [exec] at he
    split at he
    · contradiction
    · rename_i e hsome
      split at he
      · rename_i hcomp
        cases he
        have hi : i ∈ s.ids := (h.dom i).mp (by simp [hsome])
        have hok := h.status i e hsome
        have hok' : StatusOk (scheduledStatus e.status) := by
          cases hs : e.status <;> simp_all [scheduledStatus, StatusOk]
        refine ⟨h.nodup, ?_, ?_, h.snap, ?_⟩
        · intro j
          by_cases hj : j = i
          · subst hj; simp [hi]
          · simp [hj, h.dom j]
        · intro j e' hj
          by_cases hji : j = i
          · simp [hji] at hj; subst hj; exact hok'
          · simp [hji] at hj; exact h.status j e' hj
        -- 自分を除いた応募が上限未満なので、自分を足しても上限以内
        intro d' b'
        obtain ⟨h1, h2⟩ := used_upd h.nodup hi
          { e with eventDate := some d, status := scheduledStatus e.status } d' b'
        have := h.slots d' b'
        rw [h1]
        by_cases hdb : d' = d ∧ b' = e.isProd
        · obtain ⟨rfl, rfl⟩ := hdb
          split <;> omega
        · have : occupies d' b' (some { e with eventDate := some d, status := scheduledStatus e.status }) = false := by
            simp only [occupies]
            cases hd : (d == d') <;> cases hb : (e.isProd == b') <;> simp_all
          rw [this]
          simp only [Bool.false_eq_true, ↓reduceIte, Nat.add_zero]
          split at h2 <;> omega
      · contradiction
  | unschedule i =>
    simp only [exec] at he
    split at he
    · rename_i e hsome
      split at he
      · cases he
        have hi : i ∈ s.ids := (h.dom i).mp (by simp [hsome])
        exact Inv.upd h hi _ (by simp [StatusOk]) (fun d b hocc => by simp [occupies] at hocc)
      · contradiction
    · contradiction
  | ready i =>
    simp only [exec] at he
    split at he
    · rename_i e hsome
      split at he
      · cases he
        have hi : i ∈ s.ids := (h.dom i).mp (by simp [hsome])
        have hok := h.status i e hsome
        apply Inv.upd h hi
        · by_cases hs : e.status = .scheduled <;> simp [hs, StatusOk] <;> exact hok
        · intro d b hocc
          rw [hsome]
          simp only [occupies] at hocc ⊢
          have : e.status ≠ .cancelled := hok.2
          by_cases hs : e.status = .scheduled <;> simp_all
      · contradiction
    · contradiction
  | begin i ts checked =>
    simp only [exec] at he
    split at he
    · rename_i e hsome
      split at he
      · contradiction
      · cases he
        refine ⟨h.nodup, h.dom, h.status, ?_, h.slots⟩
        intro j hj
        rcases List.mem_append.mp hj with hj | hj
        · exact h.snap j hj
        · simp at hj; subst hj; exact h.status i e hsome
    · contradiction
  | post n t =>
    simp only [exec] at he
    split at he
    · rename_i j hj
      split at he
      · cases he
        refine ⟨h.nodup, h.dom, h.status, ?_, h.slots⟩
        intro j' hj'
        rcases List.mem_or_eq_of_mem_set hj' with hj' | hj'
        · exact h.snap j' hj'
        · subst hj'; exact h.snap j (List.mem_of_getElem? hj)
      · contradiction
    · contradiction
  | commit n =>
    simp only [exec] at he
    split at he
    · rename_i j hj
      split at he
      · rename_i e hsome
        cases he
        have hi : j.id ∈ s.ids := (h.dom j.id).mp (by simp [hsome])
        have hsnap := h.snap j (List.mem_of_getElem? hj)
        have hok := h.status j.id e hsome
        let s₁ : State := { s with jobs := s.jobs.eraseIdx n }
        have h₁ : Inv k s₁ := ⟨h.nodup, h.dom, h.status,
          fun j' hj' => h.snap j' (List.mem_of_mem_eraseIdx hj'), h.slots⟩
        apply Inv.upd h₁ hi
        · split
          · simp [StatusOk]
          · exact hsnap
        · intro d b hocc
          simp only [s₁, hsome, occupies] at hocc ⊢
          have : e.status ≠ .cancelled := hok.2
          split at hocc <;> simp_all [StatusOk]
      · contradiction
    · contradiction

theorem Reachable.inv {k : Nat} {s : State} (h : Reachable k s) : Inv k s := by
  induction h with
  | init => exact Inv.init k
  | step a _ he ih => exact ih.step he

/-- どんな順で操作が割り込んでも、同じ開催日（本番・テスト別）の枠は `k` 件を超えない -/
theorem slots_le {k : Nat} {s : State} (h : Reachable k s) (d : Date) (b : Bool) :
    used s d b ≤ k :=
  h.inv.slots d b

/-- `done` と `cancelled` にはならない。`scheduledStatus` の `cancelled` の場合分けは使われない -/
theorem never_done_or_cancelled {k : Nat} {s : State} (h : Reachable k s) {i : Id} {e : Entry}
    (he : s.entry i = some e) : e.status ≠ .done ∧ e.status ≠ .cancelled :=
  h.inv.status i e he

/-! ## 割り込みで起きること（具体的な手順） -/

/-- 応募 `i` の媒体 `t` に外へ投稿した回数 -/
def postCount (s : State) (i : Id) (t : Target) : Nat :=
  (s.log.filter (fun p => p.1 == i && p.2.1 == t)).length

/-- 確認ボタン（「この内容で投稿する」）を 2 回押すと、X に 2 回投稿される -/
theorem double_click_posts_twice :
    (runFrom 1 State.init
      [.create 0 true, .schedule 0 5, .begin 0 [.x] false, .begin 0 [.x] false,
       .post 0 .x, .post 1 .x]).map (postCount · 0 .x) = some 2 := by decide

/-- X に投稿している間に日程が取り消されると、日付のない「告知済み」が残る -/
theorem unschedule_during_post :
    (runFrom 1 State.init
      [.create 0 true, .schedule 0 5, .begin 0 [.x] true, .post 0 .x, .unschedule 0, .commit 0]).map
      (fun s => ((s.entry 0).map Entry.status, (s.entry 0).map Entry.eventDate))
      = some (some .announced, some none) := by decide

/-- 「告知する」で確かめた後、確認ボタンを押す前に日程が取り消されると、日付のない告知が出る -/
theorem confirm_after_unschedule :
    (runFrom 1 State.init
      [.create 0 true, .schedule 0 5, .unschedule 0, .begin 0 [.x] false, .post 0 .x, .commit 0]).map
      (fun s => (s.log, (s.entry 0).map Entry.status))
      = some ([(0, .x, none)], some .announced) := by decide

/-- 告知の後に日程を変えると、X には前の日付の告知しか出ず、新しい日付では出し直せない -/
theorem reschedule_after_announce :
    (runFrom 1 State.init
      [.create 0 true, .schedule 0 5, .begin 0 [.x] true, .post 0 .x, .commit 0,
       .schedule 0 6, .begin 0 [.x] true]).map
      (fun s => (s.log, (s.entry 0).map Entry.eventDate, (exec 1 (.post 1 .x) s).isSome))
      = some ([(0, .x, some 5)], some (some 6), false) := by decide

/-! ## 直した設計

- 応募ごとに告知を 1 つずつにする（`job` は応募ごとに 1 つ。始めるときに空いていること）
- 確認ボタンでも、始める直前に開催日を確かめる
- 投稿済みかは今のレコードで確かめ、書き戻すときも今のレコードに足す
-/

namespace Fixed

structure Job where
  targets : List Target
  done : List Target
  /-- 文面に使う開催日（始めたときのもの） -/
  date : Option Date
  deriving DecidableEq, Repr

structure State where
  entry : Id → Option Entry
  ids : List Id
  job : Id → Option Job
  log : List (Id × Target × Option Date)

def State.init : State := ⟨fun _ => none, [], fun _ => none, []⟩

def setEntry (s : State) (i : Id) (e : Entry) : State :=
  { s with entry := fun j => if j = i then some e else s.entry j }

def setJob (s : State) (i : Id) (j : Option Job) : State :=
  { s with job := fun i' => if i' = i then j else s.job i' }

def competitors (s : State) (i : Id) (d : Date) (b : Bool) : Nat :=
  (s.ids.filter (fun j => j != i && occupies d b (s.entry j))).length

inductive Action where
  | create (i : Id) (isProd : Bool)
  | schedule (i : Id) (d : Date)
  | unschedule (i : Id)
  | ready (i : Id)
  | begin (i : Id) (targets : List Target)
  | post (i : Id) (t : Target)
  | commit (i : Id)
  deriving DecidableEq, Repr

def exec (k : Nat) : Action → State → Option State
  | .create i b, s =>
    match s.entry i with
    | some _ => none
    | none => some { setEntry s i ⟨b, .applied, none, []⟩ with ids := s.ids ++ [i] }
  | .schedule i d, s =>
    match s.entry i with
    | none => none
    | some e =>
      if competitors s i d e.isProd < k then
        some (setEntry s i { e with eventDate := some d, status := scheduledStatus e.status })
      else none
  | .unschedule i, s =>
    match s.entry i with
    | some e =>
      if e.eventDate.isSome then some (setEntry s i { e with eventDate := none, status := .applied })
      else none
    | none => none
  | .ready i, s =>
    match s.entry i with
    | some e =>
      if e.eventDate.isSome then
        some (setEntry s i { e with status := if e.status = .scheduled then .ready else e.status })
      else none
    | none => none
  | .begin i ts, s =>
    match s.entry i, s.job i with
    | some e, none => if e.eventDate.isSome then some (setJob s i (some ⟨ts, [], e.eventDate⟩)) else none
    | _, _ => none
  | .post i t, s =>
    match s.entry i, s.job i with
    | some e, some j =>
      if t ∈ j.targets ∧ t ∉ e.posted ∧ t ∉ j.done then
        some { setJob s i (some { j with done := j.done ++ [t] }) with log := s.log ++ [(i, t, j.date)] }
      else none
    | _, _ => none
  | .commit i, s =>
    match s.entry i, s.job i with
    | some e, some j =>
      let posted := e.posted ++ j.done
      let st := if !posted.isEmpty && e.eventDate.isSome && e.status != .done && e.status != .cancelled
        then .announced else e.status
      some (setJob (setEntry s i { e with posted := posted, status := st }) i none)
    | _, _ => none

inductive Reachable (k : Nat) : State → Prop
  | init : Reachable k State.init
  | step {s s' : State} (a : Action) : Reachable k s → exec k a s = some s' → Reachable k s'

def postedOf (s : State) (i : Id) : List Target := ((s.entry i).map Entry.posted).getD []
def doneOf (s : State) (i : Id) : List Target := ((s.job i).map Job.done).getD []

def postCount (s : State) (i : Id) (t : Target) : Nat :=
  (s.log.filter (fun p => p.1 == i && p.2.1 == t)).length

structure Inv (s : State) : Prop where
  count : ∀ i t, postCount s i t = (if t ∈ postedOf s i then 1 else 0) + (if t ∈ doneOf s i then 1 else 0)
  disjoint : ∀ i t, t ∈ doneOf s i → t ∉ postedOf s i
  jobEntry : ∀ i, (s.job i).isSome → (s.entry i).isSome
  /-- 日程が決まっていないことと、「受付中」であることは同じ -/
  applied : ∀ i e, s.entry i = some e → (e.status = .applied ↔ e.eventDate = none)

theorem Inv.init : Inv State.init where
  count := by simp [postCount, postedOf, doneOf, State.init]
  disjoint := by simp [postedOf, doneOf, State.init]
  jobEntry := by simp [State.init]
  applied := by simp [State.init]

@[simp] theorem setEntry_entry (s : State) (i j : Id) (e : Entry) :
    (setEntry s i e).entry j = if j = i then some e else s.entry j := rfl
@[simp] theorem setEntry_job (s : State) (i : Id) (e : Entry) : (setEntry s i e).job = s.job := rfl
@[simp] theorem setEntry_log (s : State) (i : Id) (e : Entry) : (setEntry s i e).log = s.log := rfl
@[simp] theorem setJob_job (s : State) (i j : Id) (o : Option Job) :
    (setJob s i o).job j = if j = i then o else s.job j := rfl
@[simp] theorem setJob_entry (s : State) (i : Id) (o : Option Job) : (setJob s i o).entry = s.entry := rfl
@[simp] theorem setJob_log (s : State) (i : Id) (o : Option Job) : (setJob s i o).log = s.log := rfl

theorem scheduledStatus_ne_applied (st : Status) : scheduledStatus st ≠ .applied := by
  cases st <;> simp [scheduledStatus]

/-- 投稿済み・投稿中の媒体と投稿の記録が変わらないなら、投稿の数え方に関わる部分は崩れない -/
theorem Inv.of_same {s s' : State} (h : Inv s)
    (hp : ∀ i, postedOf s' i = postedOf s i) (hd : ∀ i, doneOf s' i = doneOf s i)
    (hl : s'.log = s.log)
    (hje : ∀ i, (s'.job i).isSome → (s'.entry i).isSome)
    (happ : ∀ i e, s'.entry i = some e → (e.status = .applied ↔ e.eventDate = none)) : Inv s' where
  count := by
    intro i t
    have := h.count i t
    unfold postCount at *
    rw [hl, hp, hd]
    exact this
  disjoint := by
    intro i t
    rw [hp, hd]
    exact h.disjoint i t
  jobEntry := hje
  applied := happ

/-- 既にある応募を、`posted` を変えずに書き換えたとき -/
theorem Inv.setEntry_same_posted {s : State} (h : Inv s) {i : Id} {e₀ e : Entry}
    (hs : s.entry i = some e₀) (hp : e.posted = e₀.posted)
    (happ : e.status = .applied ↔ e.eventDate = none) : Inv (setEntry s i e) := by
  apply h.of_same
  · intro i'
    by_cases hi : i' = i
    · subst hi; simp [postedOf, hs, hp]
    · simp [postedOf, hi]
  · intro i'; rfl
  · rfl
  · intro i' hj
    by_cases hi : i' = i
    · simp [hi]
    · simpa [hi] using h.jobEntry i' hj
  · intro i' e' he'
    by_cases hi : i' = i
    · simp [hi] at he'; subst he'; exact happ
    · simp [hi] at he'; exact h.applied i' e' he'

theorem Inv.step {k : Nat} {s s' : State} {a : Action} (h : Inv s) (he : exec k a s = some s') :
    Inv s' := by
  cases a with
  | create i b =>
    simp only [exec] at he
    split at he
    · contradiction
    · rename_i hnone
      cases he
      apply h.of_same
      · intro i'
        by_cases hi : i' = i
        · subst hi; simp [postedOf, setEntry, hnone]
        · simp [postedOf, setEntry, hi]
      · intro i'; rfl
      · rfl
      · intro i' hj
        by_cases hi : i' = i
        · simp [hi, setEntry]
        · simpa [hi, setEntry] using h.jobEntry i' (by simpa [setEntry] using hj)
      · intro i' e' he'
        by_cases hi : i' = i
        · simp [hi, setEntry] at he'; subst he'; simp
        · simp [hi, setEntry] at he'; exact h.applied i' e' he'
  | schedule i d =>
    simp only [exec] at he
    split at he
    · contradiction
    · rename_i e hsome
      split at he
      · cases he
        exact h.setEntry_same_posted hsome rfl (by simp [scheduledStatus_ne_applied])
      · contradiction
  | unschedule i =>
    simp only [exec] at he
    split at he
    · rename_i e hsome
      split at he
      · cases he
        exact h.setEntry_same_posted hsome rfl (by simp)
      · contradiction
    · contradiction
  | ready i =>
    simp only [exec] at he
    split at he
    · rename_i e hsome
      split at he
      · rename_i hdate
        cases he
        have hdn : e.eventDate ≠ none := by intro hn; simp [hn] at hdate
        have hne : e.status ≠ .applied := fun ha => hdn ((h.applied i e hsome).mp ha)
        exact h.setEntry_same_posted hsome rfl (by
          by_cases hs : e.status = .scheduled <;> simp [hs, hne, hdn])
      · contradiction
    · contradiction
  | begin i ts =>
    simp only [exec] at he
    split at he
    · rename_i e hsome hnone
      split at he
      · cases he
        apply h.of_same
        · intro i'; rfl
        · intro i'
          by_cases hi : i' = i
          · subst hi; simp [doneOf, setJob, hnone]
          · simp [doneOf, setJob, hi]
        · rfl
        · intro i' hj
          by_cases hi : i' = i
          · subst hi; simp [setJob, hsome]
          · simpa [setJob, hi] using h.jobEntry i' (by simpa [setJob, hi] using hj)
        · exact h.applied
      · contradiction
    · contradiction
  | post i t =>
    simp only [exec] at he
    split at he
    · rename_i e j hsome hjob
      split at he
      · rename_i hcond
        obtain ⟨_, hnp, hnd⟩ := hcond
        cases he
        have hpo : postedOf s i = e.posted := by simp [postedOf, hsome]
        have hdo : doneOf s i = j.done := by simp [doneOf, hjob]
        refine ⟨?_, ?_, ?_, ?_⟩
        · intro i' t'
          have hc := h.count i' t'
          unfold postCount at hc ⊢
          simp only [List.filter_append, List.length_append]
          rw [hc]
          simp only [postedOf, doneOf, setJob_job, setJob_entry]
          by_cases hi : i' = i
          · subst hi
            simp only [hsome, hjob, ↓reduceIte, Option.map_some, Option.getD_some]
            by_cases ht : t' = t
            · subst ht; simp [hnp, hnd]
            · have ht' : t ≠ t' := fun h => ht h.symm
              by_cases hm1 : t' ∈ e.posted <;> by_cases hm2 : t' ∈ j.done <;> simp [hm1, hm2, ht, ht']
          · have hi' : i ≠ i' := fun h => hi h.symm
            have h0 : (List.filter (fun p => p.fst == i' && p.snd.fst == t') [(i, t, j.date)]).length = 0 := by
              have hb : (i == i') = false := by simpa using hi'
              simp [List.filter, hb]
            rw [h0, Nat.add_zero]
            simp only [hi, ↓reduceIte]
            try rfl
        · intro i' t' hd
          by_cases hi : i' = i
          · subst hi
            simp only [doneOf, postedOf, setJob_job, setJob_entry, ↓reduceIte, Option.map_some,
              Option.getD_some, List.mem_append, List.mem_singleton] at hd ⊢
            rw [hsome]
            rcases hd with hd | rfl
            · have := h.disjoint i' t' (by rw [hdo]; exact hd)
              rw [hpo] at this; simpa using this
            · simpa using hnp
          · have := h.disjoint i' t' (by simpa [doneOf, setJob, hi] using hd)
            simpa [postedOf] using this
        · intro i' hj
          by_cases hi : i' = i
          · subst hi; simp [setJob, hsome]
          · simpa [setJob, hi] using h.jobEntry i' (by simpa [setJob, hi] using hj)
        · exact h.applied
      · contradiction
    · contradiction
  | commit i =>
    simp only [exec] at he
    split at he
    · rename_i e j hsome hjob
      cases he
      have hpo : postedOf s i = e.posted := by simp [postedOf, hsome]
      have hdo : doneOf s i = j.done := by simp [doneOf, hjob]
      refine ⟨?_, ?_, ?_, ?_⟩
      · intro i' t
        have hc := h.count i' t
        unfold postCount at hc ⊢
        simp only [setJob_log, setEntry_log]
        rw [hc]
        simp only [postedOf, doneOf, setJob_job, setJob_entry, setEntry_entry]
        by_cases hi : i' = i
        · subst hi
          have hdis : t ∈ j.done → t ∉ e.posted := by
            intro hm; have := h.disjoint i' t (by rw [hdo]; exact hm); rwa [hpo] at this
          simp only [hsome, hjob, ↓reduceIte, Option.map_some, Option.map_none, Option.getD_some,
            Option.getD_none, List.mem_append, List.not_mem_nil]
          by_cases hm1 : t ∈ e.posted <;> by_cases hm2 : t ∈ j.done <;> simp_all
        · simp only [hi, ↓reduceIte]
          try rfl
      · intro i' t hd
        by_cases hi : i' = i
        · subst hi; simp [doneOf, setJob] at hd
        · have := h.disjoint i' t (by simpa [doneOf, setJob, hi] using hd)
          simpa [postedOf, setEntry, hi] using this
      · intro i' hj
        by_cases hi : i' = i
        · subst hi; simp [setJob, setEntry]
        · simpa [setJob, setEntry, hi] using h.jobEntry i' (by simpa [setJob, setEntry, hi] using hj)
      · intro i' e' he'
        by_cases hi : i' = i
        · subst hi
          simp only [setJob_entry, setEntry_entry, ↓reduceIte, Option.some.injEq] at he'
          subst he'
          split
          · rename_i hcond
            simp only [Bool.and_eq_true] at hcond
            have hsome' : e.eventDate ≠ none := by
              intro hn; simp [hn] at hcond
            simp [hsome']
          · exact h.applied i' e hsome
        · simp [setJob, setEntry, hi] at he'; exact h.applied i' e' he'
    · contradiction

theorem Reachable.inv {k : Nat} {s : State} (h : Reachable k s) : Inv s := by
  induction h with
  | init => exact Inv.init
  | step a _ he ih => exact ih.step he

/-- 直した設計では、どんな順で割り込まれても同じ媒体に 2 回は投稿しない -/
theorem post_at_most_once {k : Nat} {s : State} (h : Reachable k s) (i : Id) (t : Target) :
    postCount s i t ≤ 1 := by
  have hi := h.inv
  rw [hi.count i t]
  by_cases hd : t ∈ doneOf s i
  · simp [hd, hi.disjoint i t hd]
  · simp [hd]; split <;> omega

/-- 直した設計では、「受付中」以外の応募には必ず開催日がある -/
theorem has_date_unless_applied {k : Nat} {s : State} (h : Reachable k s) {i : Id} {e : Entry}
    (he : s.entry i = some e) (hs : e.status ≠ .applied) : e.eventDate ≠ none :=
  fun hn => hs ((h.inv.applied i e he).mpr hn)

end Fixed

end LtModel
