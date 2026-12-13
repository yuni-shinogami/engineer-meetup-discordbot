/-!
# ボタン ID（customId）の組み立てと分解

`src/discordbot/interactions.ts` の `buildCustomId` / `parseCustomId` を書き直し、
「組み立ててから分解すると元に戻る」のがどんな場合かを証明する。

文字列は `List Char` で扱う。JS の文字列（UTF-16）と違うのは長さの数え方だけなので、
長さは `utf16Length` で JS の `.length` に合わせる。
-/

namespace CustomId

abbrev Str := List Char

/-- JS の `s.split(sep)`（区切りが 1 文字の場合）。`"".split(':')` は `[""]` になる。 -/
def splitOn (sep : Char) : Str → List Str
  | [] => [[]]
  | c :: cs =>
    if c = sep then [] :: splitOn sep cs
    else
      match splitOn sep cs with
      | [] => [[c]]
      | w :: ws => (c :: w) :: ws

/-- JS の `parts.join(sep)` -/
def joinWith (sep : Char) : List Str → Str
  | [] => []
  | w :: ws =>
    match ws with
    | [] => w
    | _ :: _ => w ++ sep :: joinWith sep ws

@[simp] theorem joinWith_single (sep : Char) (w : Str) : joinWith sep [w] = w := rfl

@[simp] theorem joinWith_cons_cons (sep : Char) (w v : Str) (ws : List Str) :
    joinWith sep (w :: v :: ws) = w ++ sep :: joinWith sep (v :: ws) := rfl

theorem joinWith_cons_append (sep : Char) (x y : Str) (ws : List Str) :
    joinWith sep ((x ++ y) :: ws) = x ++ joinWith sep (y :: ws) := by
  cases ws <;> simp

theorem splitOn_ne_nil (sep : Char) (s : Str) : splitOn sep s ≠ [] := by
  cases s with
  | nil => simp [splitOn]
  | cons c cs =>
    unfold splitOn
    split
    · simp
    · split <;> simp

/-- 区切りを含まない文字列は分割されない -/
theorem splitOn_of_not_mem {sep : Char} {w : Str} (h : sep ∉ w) : splitOn sep w = [w] := by
  induction w with
  | nil => rfl
  | cons c cs ih =>
    simp only [List.mem_cons, not_or] at h
    have hc : c ≠ sep := fun e => h.1 e.symm
    simp [splitOn, hc, ih h.2]

/-- 区切りを含まない `w` の直後に区切りがあれば、そこで切れる -/
theorem splitOn_append_sep {sep : Char} {w : Str} (h : sep ∉ w) (rest : Str) :
    splitOn sep (w ++ sep :: rest) = w :: splitOn sep rest := by
  induction w with
  | nil => simp [splitOn]
  | cons c cs ih =>
    simp only [List.mem_cons, not_or] at h
    have hc : c ≠ sep := fun e => h.1 e.symm
    simp [splitOn, hc, ih h.2]

/-- どの部分も区切りを含まなければ、つないでから分けると元に戻る -/
theorem splitOn_joinWith {sep : Char} (ws : List Str) (hne : ws ≠ [])
    (h : ∀ w ∈ ws, sep ∉ w) : splitOn sep (joinWith sep ws) = ws := by
  induction ws with
  | nil => contradiction
  | cons w ws ih =>
    cases ws with
    | nil => simp [splitOn_of_not_mem (h w (by simp))]
    | cons v vs =>
      rw [joinWith_cons_cons, splitOn_append_sep (h w (by simp))]
      rw [ih (by simp) (fun x hx => h x (List.mem_cons_of_mem _ hx))]

/-- 分けてからつなぐと元に戻る（こちらは無条件） -/
theorem joinWith_splitOn (sep : Char) (s : Str) : joinWith sep (splitOn sep s) = s := by
  induction s with
  | nil => rfl
  | cons c cs ih =>
    unfold splitOn
    split
    · rename_i hc
      subst hc
      cases hs : splitOn c cs with
      | nil => exact absurd hs (splitOn_ne_nil _ _)
      | cons v vs => rw [hs] at ih; simp [ih]
    · split
      · rename_i hs; exact absurd hs (splitOn_ne_nil _ _)
      · rename_i w ws hs
        rw [hs] at ih
        rw [show (c :: w) = [c] ++ w from rfl, joinWith_cons_append, ih]
        rfl

/-- 分けた部分はどれも区切りを含まない -/
theorem not_mem_of_mem_splitOn {sep : Char} {s p : Str} (hp : p ∈ splitOn sep s) : sep ∉ p := by
  induction s generalizing p with
  | nil => simp [splitOn] at hp; simp [hp]
  | cons c cs ih =>
    unfold splitOn at hp
    split at hp
    · simp only [List.mem_cons] at hp
      rcases hp with rfl | hp
      · simp
      · exact ih hp
    · rename_i hc
      split at hp
      · rename_i hs; exact absurd hs (splitOn_ne_nil _ _)
      · rename_i w ws hs
        simp only [List.mem_cons] at hp
        rcases hp with rfl | hp
        · have hw := ih (p := w) (by simp [hs])
          simp only [List.mem_cons, not_or]
          exact ⟨fun e => hc e.symm, hw⟩
        · exact ih (by simp [hs, hp])

/-! ## parseCustomId / buildCustomId -/

structure Parsed where
  key : Str
  args : List Str
  deriving DecidableEq, Repr

/--
`parseCustomId`。形式は `namespace:action[:arg...]`。
先頭 2 つをキーにし、残りを引数にする。コロンを含まない旧 ID は全体をキーにする。
-/
def parse (customId : Str) : Parsed :=
  match splitOn ':' customId with
  | a :: b :: rest => ⟨joinWith ':' [a, b], rest⟩
  | _ => ⟨customId, []⟩

/-- JS の `.length`（UTF-16 のコード単位の数）。BMP の外の文字は 2 つに数える -/
def utf16Length (s : Str) : Nat :=
  s.foldr (fun c n => (if c.val < 0x10000 then 1 else 2) + n) 0

/-- Discord の customId の上限 -/
def maxLength : Nat := 100

/-- `buildCustomId`。上限を超えると TS 版は例外を投げる。ここでは `none` にする -/
def build (key : Str) (args : List Str) : Option Str :=
  let customId := joinWith ':' (key :: args)
  if utf16Length customId > maxLength then none else some customId

/--
分解して元に戻る組み合わせ。次のどちらか。
- キーがコロンをちょうど 1 つ含み（`namespace:action`）、どの引数もコロンを含まない
- キーがコロンを含まない旧形式で、引数がない
-/
def RoundTrips (key : Str) (args : List Str) : Prop :=
  (∃ ns action, ':' ∉ ns ∧ ':' ∉ action ∧ key = ns ++ ':' :: action ∧ ∀ a ∈ args, ':' ∉ a)
  ∨ (':' ∉ key ∧ args = [])

theorem parse_of_splitOn_two {s a b : Str} {rest : List Str}
    (h : splitOn ':' s = a :: b :: rest) : parse s = ⟨a ++ ':' :: b, rest⟩ := by
  simp [parse, h]

theorem parse_of_splitOn_one {s a : Str} (h : splitOn ':' s = [a]) : parse s = ⟨s, []⟩ := by
  simp [parse, h]

/-- 組み立ててから分解すると元に戻るのは、`RoundTrips` のときであり、そのときに限る -/
theorem parse_joinWith_iff (key : Str) (args : List Str) :
    parse (joinWith ':' (key :: args)) = ⟨key, args⟩ ↔ RoundTrips key args := by
  constructor
  · intro h
    have hj := joinWith_splitOn ':' (joinWith ':' (key :: args))
    have hm : ∀ p ∈ splitOn ':' (joinWith ':' (key :: args)), ':' ∉ p :=
      fun _ hp => not_mem_of_mem_splitOn hp
    cases hs : splitOn ':' (joinWith ':' (key :: args)) with
    | nil => exact absurd hs (splitOn_ne_nil _ _)
    | cons a more =>
      cases more with
      | nil =>
        rw [parse_of_splitOn_one hs] at h
        simp only [Parsed.mk.injEq] at h
        obtain ⟨hk, ha⟩ := h
        right
        refine ⟨?_, ha.symm⟩
        rw [hs] at hj hm
        simp only [joinWith_single] at hj
        rw [← hk, ← hj]
        exact hm a (by simp)
      | cons b rest =>
        rw [parse_of_splitOn_two hs] at h
        simp only [Parsed.mk.injEq] at h
        obtain ⟨hk, ha⟩ := h
        rw [hs] at hm
        left
        refine ⟨a, b, hm a (by simp), hm b (by simp), hk.symm, ?_⟩
        intro x hx
        rw [← ha] at hx
        exact hm x (by simp [hx])
  · rintro (⟨ns, action, hns, hact, rfl, hargs⟩ | ⟨hkey, rfl⟩)
    · have hs : splitOn ':' (joinWith ':' ((ns ++ ':' :: action) :: args))
          = ns :: action :: args := by
        rw [joinWith_cons_append, show (':' :: action) = [':'] ++ action from rfl,
          joinWith_cons_append]
        simp only [List.singleton_append]
        rw [splitOn_append_sep hns]
        rw [splitOn_joinWith (action :: args) (by simp)]
        intro w hw
        simp only [List.mem_cons] at hw
        rcases hw with rfl | hw
        · exact hact
        · exact hargs w hw
      exact parse_of_splitOn_two hs
    · simp [parse, splitOn_of_not_mem hkey]

/-- `buildCustomId` が返した ID は、`RoundTrips` のときに限り元のキーと引数に戻る -/
theorem parse_build_iff {key customId : Str} {args : List Str}
    (h : build key args = some customId) :
    parse customId = ⟨key, args⟩ ↔ RoundTrips key args := by
  simp only [build] at h
  split at h
  · contradiction
  · cases h
    exact parse_joinWith_iff key args

/-- `buildCustomId` が返した ID は上限以内 -/
theorem build_length {key customId : Str} {args : List Str}
    (h : build key args = some customId) : utf16Length customId ≤ maxLength := by
  simp only [build] at h
  split at h
  · contradiction
  · cases h; omega

/-- 組み立てて分解して元に戻るかを、実際に確かめる（TS 側の検査と同じやり方） -/
def roundTrips? (key : Str) (args : List Str) : Bool :=
  parse (joinWith ':' (key :: args)) == ⟨key, args⟩

theorem roundTrips?_iff (key : Str) (args : List Str) :
    roundTrips? key args = true ↔ RoundTrips key args := by
  simp [roundTrips?, parse_joinWith_iff]

/-! ## 前提が要ることの例 -/

/-- 引数にコロンが入ると、引数が 2 つに割れる -/
example : parse (joinWith ':' ("lt:date".toList :: ["a:b".toList]))
    = ⟨"lt:date".toList, ["a".toList, "b".toList]⟩ := by decide

/-- コロンを含まないキーに引数を付けると、引数がキーに吸い込まれる -/
example : parse (joinWith ':' ("confirm".toList :: ["x".toList]))
    = ⟨"confirm:x".toList, []⟩ := by decide

/-- コロンを 2 つ含むキーは、後ろが引数に回る -/
example : parse (joinWith ':' ("a:b:c".toList :: []))
    = ⟨"a:b".toList, ["c".toList]⟩ := by decide

end CustomId
