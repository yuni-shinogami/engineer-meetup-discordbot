import CustomId

open CustomId

/-!
TS の実装と突き合わせるための実行ファイル。1 行ずつ読んで 1 行ずつ答える。

- `customid parse`: 行を customId とみなし、キーと引数をタブ区切りで返す
- `customid build`: 行を「キー<TAB>引数<TAB>…」とみなし、`buildCustomId` が受け付けるなら `ok`、
  上限超えなら `too-long`、分解で元に戻らないなら `no-roundtrip`
-/

def render (p : Parsed) : String :=
  "\t".intercalate (String.ofList p.key :: p.args.map String.ofList)

def answer (mode : String) (line : String) : String :=
  match mode with
  | "build" =>
    match splitOn '\t' line.toList with
    | key :: args =>
      match build key args with
      | none => "too-long"
      | some _ => if roundTrips? key args then "ok" else "no-roundtrip"
    | [] => "no-roundtrip"
  | _ => render (parse line.toList)

partial def loop (mode : String) (stdin stdout : IO.FS.Stream) : IO Unit := do
  let line ← stdin.getLine
  if line.isEmpty then return
  stdout.putStrLn (answer mode (String.ofList (line.toList.filter (· != '\n'))))
  loop mode stdin stdout

def main (argv : List String) : IO Unit := do
  loop (argv.headD "parse") (← IO.getStdin) (← IO.getStdout)
