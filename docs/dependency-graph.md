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
T["admin-web.ts"]
U["interaction.ts"]
V["meetup-dates.ts"]
W["x-post-url.ts"]
end
X["storage.ts"]
end
subgraph Y["image-gen"]
Z[" "]
end
subgraph 10["video"]
11[" "]
end
subgraph 12["vrchat"]
13[" "]
end
subgraph 14["x"]
15[" "]
end
end
7-->4
7-->P
9-->4
9-->U
9-->V
9-->X
9-->D
9-->F
9-->H
9-->L
9-->P
B-->4
B-->X
B-->F
B-->13
B-->P
B-->U
D-->4
D-->P
D-->13
D-->U
D-->V
D-->X
D-->L
D-->F
F-->13
F-->15
F-->4
F-->W
F-->V
F-->P
F-->Z
F-->U
H-->P
H-->4
H-->U
H-->X
H-->B
H-->N
H-->15
H-->V
H-->W
H-->F
H-->13
J-->4
J-->P
J-->U
J-->V
J-->F
J-->13
J-->15
J-->W
J-->T
L-->P
L-->U
L-->V
L-->4
L-->T
L-->X
N-->P
N-->U
N-->2
N-->11
N-->4
N-->V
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
O-->T
P-->T
Q-->4
Q-->P
R-->H
R-->L
T-->4
U-->4
V-->4
W-->4
X-->13
X-->4
```
