import CustomId

/-!
# インスタンス名をボタン ID に入れても壊れない

`features/instance/vrc-launcher.ts` の `instanceNameOf` は、VRChat の location
（`wrld_…:12345~group(…)~…`）からインスタンス名を取り出し、ボタン ID の引数に入れる。
location はコロンを含むが、取り出した名前はコロンを含まないので、ボタン ID が元に戻る。
-/

namespace CustomId

/-- `location.split(':')[1]?.split('~')[0] ?? ''` -/
def instanceNameOf (loc : Str) : Str :=
  match splitOn ':' loc with
  | _ :: b :: _ => (splitOn '~' b).headD []
  | _ => []

/-- 元の文字列に無い文字は、分けた部分にも無い -/
theorem not_mem_of_mem_splitOn' {sep x : Char} {s p : Str} (hx : x ∉ s) (hp : p ∈ splitOn sep s) :
    x ∉ p := by
  induction s generalizing p with
  | nil => simp [splitOn] at hp; subst hp; simp
  | cons c cs ih =>
    simp only [List.mem_cons, not_or] at hx
    unfold splitOn at hp
    split at hp
    · simp only [List.mem_cons] at hp
      rcases hp with rfl | hp
      · simp
      · exact ih hx.2 hp
    · split at hp
      · rename_i hs; exact absurd hs (splitOn_ne_nil _ _)
      · rename_i w ws hs
        simp only [List.mem_cons] at hp
        rcases hp with rfl | hp
        · simp only [List.mem_cons, not_or]
          exact ⟨hx.1, ih hx.2 (by simp [hs])⟩
        · exact ih hx.2 (by simp [hs, hp])

theorem headD_mem_splitOn (sep : Char) (s : Str) : (splitOn sep s).headD [] ∈ splitOn sep s := by
  cases h : splitOn sep s with
  | nil => exact absurd h (splitOn_ne_nil _ _)
  | cons w ws => simp

/-- 取り出したインスタンス名はコロンを含まない -/
theorem colon_not_mem_instanceNameOf (loc : Str) : ':' ∉ instanceNameOf loc := by
  unfold instanceNameOf
  split
  · rename_i a b rest hs
    have hb : ':' ∉ b := not_mem_of_mem_splitOn (sep := ':') (s := loc) (p := b) (by rw [hs]; simp)
    exact not_mem_of_mem_splitOn' hb (headD_mem_splitOn _ _)
  · simp

/-- どんな location でも「サブアカウントで入る」ボタンの ID は元に戻る -/
theorem join_sub_roundTrips (loc : Str) :
    parse (joinWith ':' ("vrc:join-sub".toList :: [instanceNameOf loc]))
      = ⟨"vrc:join-sub".toList, [instanceNameOf loc]⟩ := by
  rw [parse_joinWith_iff]
  left
  refine ⟨"vrc".toList, "join-sub".toList, by decide, by decide, by decide, ?_⟩
  intro a ha
  simp at ha
  subst ha
  exact colon_not_mem_instanceNameOf loc

/-- 「LT録画開始」ボタン（インスタンス名と本番かどうか）も元に戻る -/
theorem lt_rec_start_roundTrips (loc : Str) (isProd : Bool) :
    let flag := if isProd then "1".toList else "0".toList
    parse (joinWith ':' ("ltrec:start".toList :: [instanceNameOf loc, flag]))
      = ⟨"ltrec:start".toList, [instanceNameOf loc, flag]⟩ := by
  intro flag
  rw [parse_joinWith_iff]
  left
  refine ⟨"ltrec".toList, "start".toList, by decide, by decide, by decide, ?_⟩
  intro a ha
  simp only [List.mem_cons, List.not_mem_nil, or_false] at ha
  rcases ha with rfl | rfl
  · exact colon_not_mem_instanceNameOf loc
  · cases isProd <;> decide

end CustomId
