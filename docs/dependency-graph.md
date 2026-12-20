# 依存関係の図

`npm run deps:graph` で作り直す（手で書き換えない）。矢印は「import している → されている」。
フォルダーの枠だけのもの（features の各機能・vrchat など）は、中のファイルを 1 つにまとめている。

```mermaid
flowchart LR

subgraph 0["src"]
subgraph 1["canva"]
2[" "]
end
subgraph 3["discordbot"]
4["config.ts"]
subgraph 5["features"]
subgraph 6["activity"]
7[" "]
end
subgraph 8["admin"]
9[" "]
end
subgraph A["calendar"]
B[" "]
end
subgraph C["instance"]
D[" "]
end
subgraph E["lt"]
F[" "]
end
subgraph G["meetup"]
H[" "]
end
subgraph I["shift"]
J[" "]
end
subgraph K["slides"]
L[" "]
end
end
M["index.ts"]
N["interactions.ts"]
O["register-commands.ts"]
P["scheduler.ts"]
subgraph Q["shared"]
R["interaction.ts"]
S["meetup-dates.ts"]
T["x-post-url.ts"]
end
U["storage.ts"]
end
subgraph V["image-gen"]
W[" "]
end
subgraph X["video"]
Y[" "]
end
subgraph Z["vrchat"]
10[" "]
end
subgraph 11["x"]
12[" "]
end
end
7-->4
7-->N
9-->4
9-->R
9-->S
9-->U
9-->D
9-->F
9-->H
9-->J
9-->N
B-->4
B-->U
B-->F
B-->10
B-->N
B-->R
D-->4
D-->N
D-->10
D-->R
D-->S
D-->U
D-->J
D-->F
F-->10
F-->12
F-->4
F-->T
F-->S
F-->N
F-->W
F-->R
H-->N
H-->4
H-->R
H-->U
H-->B
H-->L
H-->12
H-->S
H-->T
H-->F
H-->10
J-->N
J-->R
J-->S
J-->4
J-->U
L-->N
L-->R
L-->2
L-->Y
L-->4
L-->S
M-->4
M-->7
M-->9
M-->B
M-->D
M-->F
M-->H
M-->J
M-->L
M-->N
M-->O
M-->P
O-->4
O-->N
P-->H
P-->J
R-->4
S-->4
T-->4
U-->10
U-->4
```
