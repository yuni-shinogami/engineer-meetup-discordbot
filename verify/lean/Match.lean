/-!
# `/match` のおすすめ

`features/match/`（feat/match）の `recommend` と、それが読む記録（`MatchStore`）を書き直す。

- 似ている度合い（TS では小数のコサイン類似度）は、大小を比べられる値 `Nat` として抽象化する
- Discord のユーザーと VRChat のユーザーは番号で表す
-/

namespace Match

abbrev Discord := Nat
abbrev Vrc := Nat

/-! ## 記録（MatchStore） -/

structure Store where
  /-- 申し込んだ Discord ユーザー → VRChat ユーザー -/
  optin : Discord → Option Vrc
  /-- 確認中の Discord ユーザー → VRChat ユーザー -/
  pending : Discord → Option Vrc
  /-- その夜ボタンを押した人（`checkins[date]`。回は 1 つに絞って考える） -/
  checkins : List Discord

def Store.empty : Store := ⟨fun _ => none, fun _ => none, []⟩

/-- `dropUser` -/
def dropUser (s : Store) (d : Discord) : Store :=
  { optin := fun d' => if d' = d then none else s.optin d'
    pending := fun d' => if d' = d then none else s.pending d'
    checkins := s.checkins.filter (· != d) }

/-- `confirm`。同じ VRChat アカウントで申し込んでいたほかの人を外してから、申し込みにする -/
def confirm (s : Store) (d : Discord) : Option Store :=
  match s.pending d with
  | none => none
  | some v =>
    let others := fun d' => d' ≠ d ∧ s.optin d' = some v
    some { optin := fun d' => if d' = d then some v else if others d' then none else s.optin d'
           pending := fun d' => if d' = d then none else s.pending d'
           checkins := s.checkins.filter (fun d' => !decide (others d')) }

def checkIn (s : Store) (d : Discord) : Store :=
  { s with checkins := if d ∈ s.checkins then s.checkins else s.checkins ++ [d] }

inductive Action where
  | start (d : Discord) (v : Vrc)
  | confirm (d : Discord)
  | remove (d : Discord)
  | checkIn (d : Discord)

def exec : Action → Store → Option Store
  | .start d v, s => some { s with pending := fun d' => if d' = d then some v else s.pending d' }
  | .confirm d, s => confirm s d
  | .remove d, s => some (dropUser s d)
  | .checkIn d, s => some (checkIn s d)

inductive Reachable : Store → Prop
  | init : Reachable Store.empty
  | step {s s' : Store} (a : Action) : Reachable s → exec a s = some s' → Reachable s'

/-- 同じ VRChat アカウントで申し込んでいるのは 1 人だけ。その夜の一覧に同じ人は 2 回入らない -/
structure Inv (s : Store) : Prop where
  injective : ∀ d₁ d₂ v, s.optin d₁ = some v → s.optin d₂ = some v → d₁ = d₂
  nodup : s.checkins.Nodup

theorem Inv.step {s s' : Store} {a : Action} (h : Inv s) (he : exec a s = some s') : Inv s' := by
  cases a with
  | start d v => cases he; exact ⟨h.injective, h.nodup⟩
  | confirm d =>
    simp only [exec, confirm] at he
    split at he
    · contradiction
    · rename_i v hv
      cases he
      constructor
      · intro d₁ d₂ w h₁ h₂
        by_cases e₁ : d₁ = d <;> by_cases e₂ : d₂ = d
        · rw [e₁, e₂]
        · have hv : v = w := by simpa [e₁] using h₁
          subst hv
          by_cases ho : s.optin d₂ = some v
          · simp [e₂, ho] at h₂
          · simp [e₂, ho] at h₂
        · have hv : v = w := by simpa [e₂] using h₂
          subst hv
          by_cases ho : s.optin d₁ = some v
          · simp [e₁, ho] at h₁
          · simp [e₁, ho] at h₁
        · simp [e₁, e₂] at h₁ h₂
          exact h.injective d₁ d₂ w h₁.2 h₂.2
      · exact h.nodup.filter _
  | remove d =>
    cases he
    constructor
    · intro d₁ d₂ v h₁ h₂
      simp only [dropUser] at h₁ h₂
      split at h₁ <;> split at h₂ <;> first | contradiction | exact h.injective d₁ d₂ v h₁ h₂
    · exact h.nodup.filter _
  | checkIn d =>
    cases he
    refine ⟨h.injective, ?_⟩
    simp only [checkIn]
    split
    · exact h.nodup
    · rename_i hn
      exact List.nodup_append.mpr ⟨h.nodup, List.nodup_cons.mpr ⟨by simp, List.nodup_nil⟩,
        fun a ha b hb => by simp at hb; subst hb; exact fun e => hn (e ▸ ha)⟩

theorem Reachable.inv {s : Store} (h : Reachable s) : Inv s := by
  induction h with
  | init => exact ⟨by simp [Store.empty], List.nodup_nil⟩
  | step a _ he ih => exact ih.step he

/-! ## おすすめ（recommend） -/

structure Rec where
  user : Discord
  vrc : Vrc
  similarity : Nat
  shared : Nat
  deriving DecidableEq, Repr

/-- 似ている順（同じなら共通のタグが多い順）。TS の `sort` の比較と同じ並び -/
def before (a b : Rec) : Bool :=
  a.similarity > b.similarity || (a.similarity == b.similarity && a.shared ≥ b.shared)

/-- その夜ボタンを押した `d` を候補にするか。`score v` は self と VRChat ユーザー `v` の
（似ている度合い, 共通のタグの数）で、プロフィールがない人は `none` -/
def cand (s : Store) (score : Vrc → Option (Nat × Nat)) (self : Discord) (me : Vrc) (d : Discord) :
    Option Rec :=
  if d = self then none
  else
    match s.optin d with
    | none => none
    | some v =>
      if v = me then none
      else
        match score v with
        | none => none
        | some p => some ⟨d, v, p.1, p.2⟩

/-- `recommend` -/
def recommend (s : Store) (score : Vrc → Option (Nat × Nat)) (self : Discord) (count : Nat) : List Rec :=
  match s.optin self with
  | none => []
  | some me =>
    match score me with
    | none => []
    | some _ => ((s.checkins.filterMap (cand s score self me)).mergeSort before).take count

theorem cand_spec {s : Store} {score : Vrc → Option (Nat × Nat)} {self : Discord} {me : Vrc}
    {d : Discord} {r : Rec} (h : cand s score self me d = some r) :
    r.user = d ∧ d ≠ self ∧ s.optin d = some r.vrc ∧ r.vrc ≠ me ∧ (score r.vrc).isSome := by
  unfold cand at h
  split at h
  · contradiction
  · rename_i hself
    split at h
    · contradiction
    · rename_i v hv
      split at h
      · contradiction
      · rename_i hvme
        split at h
        · contradiction
        · rename_i p hp
          cases h
          exact ⟨rfl, hself, hv, hvme, by simp [hp]⟩

theorem before_trans : ∀ a b c : Rec, before a b = true → before b c = true → before a c = true := by
  intro a b c h₁ h₂
  simp only [before, Bool.or_eq_true, Bool.and_eq_true, decide_eq_true_eq, beq_iff_eq] at *
  omega

theorem before_total : ∀ a b : Rec, (before a b || before b a) = true := by
  intro a b
  simp only [before, Bool.or_eq_true, Bool.and_eq_true, decide_eq_true_eq, beq_iff_eq]
  omega

theorem mem_recommend {s : Store} {score : Vrc → Option (Nat × Nat)} {self : Discord} {count : Nat}
    {r : Rec} (hr : r ∈ recommend s score self count) :
    r.user ≠ self ∧ r.user ∈ s.checkins ∧ s.optin r.user = some r.vrc ∧ s.optin self ≠ some r.vrc ∧
    (score r.vrc).isSome := by
  unfold recommend at hr
  split at hr
  · simp at hr
  · rename_i me hme
    split at hr
    · simp at hr
    · have hm := (List.mergeSort_perm _ _).mem_iff.mp (List.mem_of_mem_take hr)
      obtain ⟨d, hd, hf⟩ := List.mem_filterMap.mp hm
      obtain ⟨rfl, hself, hv, hvme, hs⟩ := cand_spec hf
      refine ⟨hself, hd, hv, ?_, hs⟩
      rw [hme]; intro e; exact hvme (Option.some.inj e).symm

/-- 自分自身と、自分と同じ VRChat アカウントの人は薦めない。薦めるのはその夜ボタンを押し、
申し込んでいて、プロフィールのある人だけ -/
theorem not_self {s : Store} {score : Vrc → Option (Nat × Nat)} {self : Discord} {count : Nat}
    {r : Rec} (hr : r ∈ recommend s score self count) : r.user ≠ self ∧ s.optin self ≠ some r.vrc :=
  ⟨(mem_recommend hr).1, (mem_recommend hr).2.2.2.1⟩

theorem length_recommend (s : Store) (score : Vrc → Option (Nat × Nat)) (self : Discord) (count : Nat) :
    (recommend s score self count).length ≤ count := by
  unfold recommend
  split
  · simp
  · split
    · simp
    · exact List.length_take_le _ _

/-- 似ている順に並ぶ -/
theorem sorted_recommend (s : Store) (score : Vrc → Option (Nat × Nat)) (self : Discord) (count : Nat) :
    (recommend s score self count).Pairwise (fun a b => before a b = true) := by
  unfold recommend
  split
  · simp
  · split
    · simp
    · exact (List.pairwise_mergeSort before_trans before_total _).sublist (List.take_sublist _ _)

theorem filterMap_sublist_of_self {α : Type} {f : α → Option α} (hf : ∀ a b, f a = some b → b = a)
    (l : List α) : List.Sublist (l.filterMap f) l := by
  induction l with
  | nil => simp
  | cons a as ih =>
    rw [List.filterMap_cons]
    cases h : f a with
    | none => exact ih.cons a
    | some b => rw [hf a b h]; exact ih.cons₂ a

theorem nodup_map_of_imp {α β γ : Type} {f : α → β} {g : α → γ} :
    ∀ {l : List α}, (l.map g).Nodup → (∀ a ∈ l, ∀ b ∈ l, f a = f b → g a = g b) → (l.map f).Nodup
  | [], _, _ => List.nodup_nil
  | a :: as, hg, h => by
    rw [List.map_cons, List.nodup_cons] at hg ⊢
    refine ⟨?_, nodup_map_of_imp hg.2 (fun x hx y hy => h x (by simp [hx]) y (by simp [hy]))⟩
    intro hm
    obtain ⟨b, hb, hfb⟩ := List.mem_map.mp hm
    exact hg.1 (List.mem_map.mpr ⟨b, hb, (h a (by simp) b (by simp [hb]) hfb.symm).symm⟩)

/-- 記録が正しく保たれていれば、同じ人を 2 回薦めない（Discord でも VRChat でも） -/
theorem nodup_recommend {s : Store} (hs : Reachable s) (score : Vrc → Option (Nat × Nat))
    (self : Discord) (count : Nat) :
    ((recommend s score self count).map Rec.user).Nodup ∧
    ((recommend s score self count).map Rec.vrc).Nodup := by
  have hinv := hs.inv
  have users : ((recommend s score self count).map Rec.user).Nodup := by
    unfold recommend
    split
    · simp
    · split
      · simp
      · rename_i me _ _ _
        apply List.Nodup.sublist (List.Sublist.map _ (List.take_sublist _ _))
        rw [List.Perm.nodup_iff ((List.mergeSort_perm _ _).map _), List.map_filterMap]
        apply List.Nodup.sublist _ hinv.nodup
        apply filterMap_sublist_of_self
        intro d u hu
        obtain ⟨r, hr, rfl⟩ := Option.map_eq_some_iff.mp hu
        exact (cand_spec hr).1
  refine ⟨users, nodup_map_of_imp users ?_⟩
  -- 薦めた人の VRChat ユーザーは申し込みから引いたもので、申し込みは VRChat ごとに 1 人
  intro a ha b hb hv
  exact hinv.injective _ _ _ (mem_recommend ha).2.2.1 (hv ▸ (mem_recommend hb).2.2.1)

end Match
