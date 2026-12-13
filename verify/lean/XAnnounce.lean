/-!
# X の LT 告知文

`features/lt/announce-text.ts` の `buildXAnnounceText` を書き直す。

- テンプレートの `{when}`・`{speaker}`・`{title}` を、書かれたとおりの文字列で置き換える
- 文面が X の上限（重み付きで 280）を超えたら、タイトルの末尾を 1 文字ずつ削って「…」を付ける

文字は Unicode の文字（コードポイント）単位で扱う。これが意図した動き。
TS 版との突き合わせ（`xannounce.diff.test.ts`）で、ここからずれるところを探す。
-/

namespace XAnnounce

abbrev Str := List Char

/-- `weightedLength` の 1 文字分。ラテン文字などは 1、日本語を含むそれ以外は 2 -/
def weight (c : Char) : Nat := if c.val ≤ 4351 then 1 else 2

def weightOf : Str → Nat
  | [] => 0
  | c :: cs => weight c + weightOf cs

def maxWeight : Nat := 280

def ellipsis : Char := '…'

theorem weight_le_two (c : Char) : weight c ≤ 2 := by
  unfold weight; split <;> omega

@[simp] theorem weightOf_nil : weightOf [] = 0 := rfl

@[simp] theorem weightOf_cons (c : Char) (cs : Str) : weightOf (c :: cs) = weight c + weightOf cs := rfl

@[simp] theorem weightOf_append (a b : Str) : weightOf (a ++ b) = weightOf a + weightOf b := by
  induction a with
  | nil => simp
  | cons c cs ih => simp [weightOf, ih]; omega

theorem weightOf_le_of_length_le_one {t : Str} (h : t.length ≤ 1) : weightOf t ≤ 2 := by
  match t, h with
  | [], _ => simp
  | [c], _ => simp [weightOf, weight_le_two]

/-! ## タイトルの詰め方 -/

/-- タイトルの末尾を、`ok` になるか 1 文字になるまで削る（燃料 `n` は削れる回数の上限） -/
def shrinkAux (ok : Str → Bool) : Nat → Str → Str
  | 0, t => t
  | n + 1, t => if t.length > 1 ∧ ok t = false then shrinkAux ok n t.dropLast else t

def shrink (ok : Str → Bool) (t : Str) : Str := shrinkAux ok t.length t

/-- 削った結果は `ok` か、1 文字以下 -/
theorem shrinkAux_spec (ok : Str → Bool) (n : Nat) (t : Str) (hn : t.length ≤ n + 1) :
    ok (shrinkAux ok n t) = true ∨ (shrinkAux ok n t).length ≤ 1 := by
  induction n generalizing t with
  | zero => right; simpa [shrinkAux] using hn
  | succ n ih =>
    simp only [shrinkAux]
    split
    · apply ih; simp; omega
    · rename_i hc
      by_cases hl : t.length > 1
      · left; cases hok : ok t <;> simp_all
      · right; omega

theorem shrink_spec (ok : Str → Bool) (t : Str) :
    ok (shrink ok t) = true ∨ (shrink ok t).length ≤ 1 :=
  shrinkAux_spec ok t.length t (by omega)

/-- 削った結果は元のタイトルの先頭部分 -/
theorem shrinkAux_prefix (ok : Str → Bool) (n : Nat) (t : Str) : shrinkAux ok n t <+: t := by
  induction n generalizing t with
  | zero => exact List.prefix_refl t
  | succ n ih =>
    simp only [shrinkAux]
    split
    · exact (ih t.dropLast).trans (List.dropLast_prefix t)
    · exact List.prefix_refl t

/-- `buildXAnnounceText`。`compose` はタイトルを受け取って文面を作る関数 -/
def build (compose : Str → Str) (title : Str) : Str :=
  if weightOf (compose title) ≤ maxWeight then compose title
  else
    let ok := fun t => decide (weightOf (compose (t ++ [ellipsis])) ≤ maxWeight)
    compose (shrink ok title ++ [ellipsis])

/-- 上限に収まるなら、タイトルは削らない -/
theorem build_of_fits {compose : Str → Str} {title : Str}
    (h : weightOf (compose title) ≤ maxWeight) : build compose title = compose title := by
  simp [build, h]

/-- 文面はいつも、元のタイトルか、その先頭部分に「…」を付けたものから作られる -/
theorem build_shape (compose : Str → Str) (title : Str) :
    build compose title = compose title ∨
    ∃ p, p <+: title ∧ build compose title = compose (p ++ [ellipsis]) := by
  unfold build
  split
  · left; rfl
  · right; exact ⟨_, shrinkAux_prefix _ _ _, rfl⟩

/--
タイトル以外の部分（`pre` と `post`）の重さが上限より 4 以上小さければ、どんなタイトルでも上限に収まる。
4 は「タイトルを 1 文字（最大 2）まで削ったとき」と「…」（2）の分。
いまのテンプレートでは、名前 50 文字・X アカウント 15 文字のときでもタイトル以外は 232。
-/
theorem build_le (pre post title : Str) (h : weightOf pre + weightOf post + 4 ≤ maxWeight) :
    weightOf (build (fun t => pre ++ t ++ post) title) ≤ maxWeight := by
  unfold build
  split
  · assumption
  · rename_i hn
    simp only
    rcases shrink_spec (fun t => decide (weightOf (pre ++ (t ++ [ellipsis]) ++ post) ≤ maxWeight)) title
      with hok | hlen
    · simpa using hok
    · have := weightOf_le_of_length_le_one hlen
      have he : weightOf [ellipsis] = 2 := by decide
      simp only [weightOf_append] at *
      omega

/-- タイトル以外の部分だけで上限を超えていれば、タイトルを削っても収まらない -/
theorem build_over (pre post title : Str) (h : weightOf pre + weightOf post > maxWeight) :
    weightOf (build (fun t => pre ++ t ++ post) title) > maxWeight := by
  rcases build_shape (fun t => pre ++ t ++ post) title with h' | ⟨p, _, h'⟩ <;>
    rw [h'] <;> simp <;> omega

/-! ## テンプレートの置き換え（書かれたとおりの文字列で） -/

/-- `s` の中で最初に `pat` が現れたところを `rep` に置き換える。現れなければそのまま -/
def replaceFirst (pat rep : Str) : Str → Str
  | [] => if pat = [] then rep else []
  | c :: cs =>
    if pat <+: (c :: cs) then rep ++ (c :: cs).drop pat.length
    else c :: replaceFirst pat rep cs

/-- 「暁さん @akatsuki」形式。名前が既に「さん」で終わっていれば重ねない -/
def speakerLabel (name : Str) (xAccount : Option Str) : Str :=
  let san := "さん".toList
  let n := if san <:+ name then name else name ++ san
  match xAccount with
  | some a => n ++ " @".toList ++ a
  | none => n

def compose (template whenText speaker : Str) (title : Str) : Str :=
  replaceFirst "{title}".toList title
    (replaceFirst "{speaker}".toList speaker (replaceFirst "{when}".toList whenText template))

end XAnnounce
