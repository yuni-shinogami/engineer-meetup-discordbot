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
subgraph I["notice"]
J[" "]
end
subgraph K["shift"]
L[" "]
end
subgraph M["slides"]
N[" "]
end
end
O["index.ts"]
P["interactions.ts"]
Q["register-commands.ts"]
R["scheduler.ts"]
subgraph S["shared"]
T["interaction.ts"]
U["meetup-dates.ts"]
V["x-post-url.ts"]
end
W["storage.ts"]
end
subgraph X["image-gen"]
Y[" "]
end
subgraph Z["video"]
10[" "]
end
subgraph 11["vrchat"]
12[" "]
end
subgraph 13["x"]
14[" "]
end
end
7-->4
7-->P
9-->4
9-->T
9-->U
9-->W
9-->D
9-->F
9-->H
9-->L
9-->P
B-->4
B-->W
B-->F
B-->12
B-->P
B-->T
D-->4
D-->P
D-->12
D-->T
D-->U
D-->W
D-->L
D-->F
F-->12
F-->14
F-->4
F-->V
F-->U
F-->P
F-->Y
F-->T
H-->P
H-->4
H-->T
H-->W
H-->B
H-->N
H-->14
H-->U
H-->V
H-->F
H-->12
J-->P
J-->T
J-->U
J-->F
J-->12
J-->14
J-->4
J-->V
L-->P
L-->T
L-->U
L-->4
L-->W
N-->P
N-->T
N-->2
N-->10
N-->4
N-->U
O-->4
O-->7
O-->9
O-->B
O-->D
O-->F
O-->H
O-->J
O-->L
O-->N
O-->P
O-->Q
O-->R
Q-->4
Q-->P
R-->H
R-->L
T-->4
U-->4
V-->4
W-->12
W-->4
```
