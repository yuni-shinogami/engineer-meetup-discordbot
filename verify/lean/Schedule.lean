/-!
# 運営が日程を確定するときの候補日

`features/lt/commands/lt-schedule.ts` の `scheduleDateChoices` を書き直す。
日付（`YYYY-MM-DD`）は辞書順と日付順が同じなので、`Nat` で表す。
-/

namespace Schedule

abbrev Date := Nat

/-- セレクトの選択肢は 25 個まで。末尾の「その他の日付」の分を空けておく -/
def maxOptions : Nat := 24

/-- 希望日を先頭に、通常の候補日を続ける。確定済みの日が無ければ先頭に足す -/
def choices (preferred candidates : List Date) (eventDate : Option Date) : List Date :=
  let pref := preferred.mergeSort (fun a b => decide (a ≤ b))
  let merged := pref ++ candidates.filter (fun d => !decide (d ∈ pref))
  let merged := match eventDate with
    | some e => if e ∈ merged then merged else e :: merged
    | none => merged
  merged.take maxOptions

theorem length_choices (p c : List Date) (e : Option Date) : (choices p c e).length ≤ maxOptions := by
  unfold choices
  exact List.length_take_le _ _

/-- 希望日と候補日にそれぞれ重複がなければ、選択肢にも重複はない -/
theorem nodup_choices {p c : List Date} (hp : p.Nodup) (hc : c.Nodup) (e : Option Date) :
    (choices p c e).Nodup := by
  unfold choices
  have hpref : (p.mergeSort (fun a b => decide (a ≤ b))).Nodup :=
    (List.mergeSort_perm _ _).nodup_iff.mpr hp
  have hm : (p.mergeSort (fun a b => decide (a ≤ b)) ++
      c.filter (fun d => !decide (d ∈ p.mergeSort (fun a b => decide (a ≤ b))))).Nodup := by
    refine List.nodup_append.mpr ⟨hpref, hc.filter _, ?_⟩
    intro a ha b hb hab
    subst hab
    simp only [List.mem_filter, Bool.not_eq_eq_eq_not, Bool.not_true, decide_eq_false_iff_not] at hb
    exact hb.2 ha
  apply List.Nodup.sublist (List.take_sublist _ _)
  split
  · split
    · exact hm
    · rename_i hn
      exact List.nodup_cons.mpr ⟨hn, hm⟩
  · exact hm

/-- 確定済みの日は、希望日と候補日が合わせて 23 件以下なら必ず選択肢に入る
（候補日は `LT_DATE_CANDIDATES` の 8 件、希望日はその中から選ぶので、普段は 16 件以下） -/
theorem eventDate_mem {p c : List Date} {e : Date} (h : p.length + c.length ≤ maxOptions - 1) :
    e ∈ choices p c (some e) := by
  unfold choices
  have hlen : (p.mergeSort (fun a b => decide (a ≤ b)) ++
      c.filter (fun d => !decide (d ∈ p.mergeSort (fun a b => decide (a ≤ b))))).length
      ≤ p.length + c.length := by
    simp only [List.length_append, List.length_mergeSort]
    have := List.length_filter_le (fun d => !decide (d ∈ p.mergeSort (fun a b => decide (a ≤ b)))) c
    omega
  simp only
  split
  · rename_i hin
    rw [List.take_of_length_le (by unfold maxOptions at h ⊢; omega)]
    exact hin
  · rw [List.take_of_length_le (by simp only [List.length_cons]; unfold maxOptions at h ⊢; omega)]
    simp

/-- 希望日が 24 件もあると、確定済みの日が選択肢から落ちる -/
example : 100 ∉ choices (List.range 24) [100] (some 100) := by
  have hs : (List.range 24).mergeSort (fun a b => decide (a ≤ b)) = List.range 24 :=
    List.mergeSort_of_pairwise (by decide)
  simp only [choices, hs]
  decide

end Schedule
