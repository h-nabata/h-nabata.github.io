# データベースの構造例

「新規・サンプル」の「データベースの構造例」から読み込めます。同梱ファイルを使うので、構造例を開く操作では外部のデータベースへアクセスしません。読み込んだ構造をプロジェクトJSONに保存すると、データベース名、レコード番号、出典URLも保存されます。

## 分子

PubChemのPUG RESTから取得した3Dコンフォマーです。SDFの原子座標と結合表を収録し、描画に使わない付加データを省きました。これらはPubChemが生成した立体構造です。配座を比較する場合は、対象とする電荷・プロトン化状態と計算条件を決めてから構造を最適化してください。[PubChem3D](https://pubchem.ncbi.nlm.nih.gov/docs/pubchem3d)・[取得方法](https://pubchem.ncbi.nlm.nih.gov/docs/pug-rest)

| 構造 | 原子数 | 出典 |
|---|---:|---|
| カフェイン | 24 | [PubChem CID 2519](https://pubchem.ncbi.nlm.nih.gov/compound/2519#section=3D-Conformer) |
| アセチルサリチル酸 | 21 | [PubChem CID 2244](https://pubchem.ncbi.nlm.nih.gov/compound/2244#section=3D-Conformer) |
| L-アラニン | 13 | [PubChem CID 5950](https://pubchem.ncbi.nlm.nih.gov/compound/5950#section=3D-Conformer) |
| D-グルコース | 24 | [PubChem CID 5793](https://pubchem.ncbi.nlm.nih.gov/compound/5793#section=3D-Conformer) |
| シクロヘキサン | 18 | [PubChem CID 8078](https://pubchem.ncbi.nlm.nih.gov/compound/8078#section=3D-Conformer) |
| ジメチルスルホキシド | 10 | [PubChem CID 679](https://pubchem.ncbi.nlm.nih.gov/compound/679#section=3D-Conformer) |

## 結晶

Crystallography Open DatabaseのPSDIミラーから取得したCIFを収録しました。読込時にCIFの対称操作を適用し、慣用単位胞内の位置を表示します。セル、座標、対称操作、論文情報は取得時の値です。結合線は原子間距離からの推定です。[CODの配布条件と引用案内](https://cod.psdi.ac.uk/)

| 構造 | 単位胞内の原子数 | 出典 |
|---|---:|---|
| 岩塩型NaCl | 8 | Walkerほか、2004年、25 °C。[COD 9003308](https://cod.psdi.ac.uk/9003308.cif) |
| ダイヤモンド型Si | 8 | Homほか、1975年、25 °C。[COD 9011998](https://cod.psdi.ac.uk/9011998.cif) |
| α-Fe（体心立方） | 2 | Wyckoff、1963年、298 K。[COD 9008536](https://cod.psdi.ac.uk/9008536.cif) |
| Cu（面心立方） | 4 | Wyckoff、1963年。[COD 9008468](https://cod.psdi.ac.uk/9008468.cif) |
| α-石英 | 9 | Levienほか、1980年、1 atm。[COD 9000775](https://cod.psdi.ac.uk/9000775.cif) |
| ルチル（TiO₂） | 6 | Meagher・Lager、1979年、25 °C。[COD 9004141](https://cod.psdi.ac.uk/9004141.cif) |
| ベンゼン分子結晶 | 48 | Budzianowski・Katrusiak、2006年、296(2) K。[COD 2100348](https://cod.psdi.ac.uk/2100348.cif) |

2026年12月2日に取得しました。原データを取り直すには、PubChemは `https://pubchem.ncbi.nlm.nih.gov/rest/pug/compound/cid/<CID>/SDF?record_type=3d`、CODは `https://cod.psdi.ac.uk/<COD番号>.cif` を使います。CIFの改訂番号はファイル先頭のコメントに記載されています。
