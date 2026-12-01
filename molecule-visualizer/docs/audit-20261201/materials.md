# 分子・結晶・表面・非晶質・液体の実機検証

11種類の入力をアプリのXYZ読込・書出とローカルブリッジで検証した。全系でtbliteのエネルギーと力を計算し、周期系では応力も取得した。表面上の経路緩和と下層固定の構造最適化は、通常のジョブキューから実行した。Lennard–Jones液体、シリカガラス、非晶性ポリマーの初期構造は独立した古典MDで作製した。

## 構造と単点計算

構造名をクリックすると入力ファイルを開ける。真空付きスラブを含め、表の周期系はすべて3方向周期である。表のエネルギーは記載した構造全体の値で、組成や計算法の異なる行の差には物理的な意味を与えていない。最大力は各原子の力ベクトルのノルムの最大値である。表面反応の行のみ初期経路の第1像を示す。

| 対象 | 構造 | 原子数 | tblite | エネルギー (eV) | 最大力 (eV/Å) |
|---|---|---:|---|---:|---:|
| 孤立分子 | [水](../../examples/materials/water.xyz) | 3 | GFN2-xTB | −137.967776 | 0.749525 |
| 分子結晶 | [固体CO₂、Pa-3の理想配置](../../examples/materials/dry-ice.xyz) | 12 | GFN2-xTB | −1122.954214 | 1.801968 |
| 金属結晶 | [面心立方Cu](../../examples/materials/copper.xyz) | 4 | GFN1-xTB | −485.936232 | 0.000031 |
| イオン結晶 | [岩塩NaClの原始セル](../../examples/materials/halite.xyz) | 2 | GFN2-xTB | −130.755571 | 0.000059 |
| 酸化物表面 | [MgO(001)、4層](../../examples/materials/mgo-surface.xyz) | 16 | GFN1-xTB | −1176.723356 | 1.686884 |
| 表面吸着種 | [水／MgO(001)](../../examples/materials/mgo-water.xyz) | 19 | GFN1-xTB | −1333.212833 | 1.647653 |
| 表面反応 | [グラフェン上のエポキシ酸素の移動、5像](../../examples/materials/graphene-epoxide-path.xyz) | 9/像 | GFN2-xTB | −571.776345 | 4.281452 |
| 結晶性ポリマー | [斜方晶ポリエチレン、鎖方向は周期境界越しに接続](../../examples/polyethylene-periodic.xyz) | 24 | GFN2-xTB | −688.495909 | 0.927870 |
| 非晶性ポリマーの短鎖モデル | [熱処理した有限炭化水素鎖3本](../../examples/materials/polyethylene-disordered.xyz) | 258 | GFN2-xTB | −7316.067930 | 0.801143 |
| アモルファスシリカ | [溶融・急冷したSiO₂](../../examples/materials/silica-glass.xyz) | 192 | GFN1-xTB | −19968.819526 | 6.842308 |
| 液体 | [定積100 Kの液体Arの瞬間構造](../../examples/materials/liquid-argon.xyz) | 108 | GFN2-xTB | −12580.744254 | 0.166623 |

上記はブリッジのネイティブAPIと、同じハミルトニアンを使う独立したPythonアダプター `tblite.ase.TBLite` で二重に評価した。11系の最大絶対差はエネルギー8.1×10⁻⁸ eV、力成分2.96×10⁻⁴ eV/Å、応力成分1.34×10⁻⁶ eV/Å³で、すべて裸のMgO表面で観測した。比較は単位・符号・格子の受け渡しを検査する。金属の平衡格子、吸着エネルギー、液体やガラスの物性の精度については別の検証が必要になる。[tblite Python API](https://tblite.readthedocs.io/en/latest/api/python.html)

全構造の未丸めの単点・参照差と表面ジョブの収束値を[計測記録](tblite-materials.json)に収録した。

## 力・応力・表面反応の検算

| 計算 | 条件 | 実測 |
|---|---|---|
| 水のH原子のy方向の力 | 変位±0.0005 Å、異なる計算器でエネルギー中心差分 | ブリッジ −0.153506、差分 −0.153496 eV/Å |
| NaClの法線応力 | 一方の原子を(0.08, 0.07, −0.03) Å移動。分率座標一定でセルに±0.0005のひずみ | σxx はブリッジ −0.0363690、差分 −0.0363794 eV/Å³ |
| 同じNaClのせん断応力 | y,zの単純せん断に対するエネルギー微分を基準体積で除す | σyz はブリッジ 6.25064×10⁻⁶、差分 6.26907×10⁻⁶ eV/Å³ |
| 水／MgO(001)の最適化 | 下2層8原子固定、上層と水をL-BFGSで緩和。最大変位0.04 Å、力の閾値0.04 eV/Å | 配布XYZから26ステップ、可動原子最大力0.036884 eV/Å、固定層最大変位0 Å |
| グラフェン上の酸素の移動 | 2×2セル、GFN2-xTB、5像、端点緩和後にCI-NEB/FIRE。ばね0.5 eV/Å²、最大変位0.04 Å、CI開始2ステップ | 71ステップ、最終有効最大力0.035904 eV/Å、障壁2.237106 eV |

表面反応の障壁は11月24日の同一条件の結果と10⁻⁵ eV以内で一致した。Oと近接するC原子の組が入れ替わる運動を対象としている。今回はDFTとの障壁比較、Γ点以外のフォノン、IRCによる接続確認を行っていない。MgOの水についても、固定セルでの緩和を確認した範囲である。

## Cuで判明したセルサイズ依存性

立方晶の対称性により、原子に働く力は格子定数が平衡値からずれていても小さくなりうる。Cuの立方セルの一辺を0.1 Å刻みで変え、エネルギーが最も低い格子定数を求めた。ブリッジのtbliteアダプターにはk点メッシュの入力がない。

| 評価条件 | 4原子セル | 2×2×2スーパーセル、32原子 |
|---|---:|---:|
| ブリッジのGFN1-xTB | 4.3 Å | 3.9 Å |
| ASEのCu用EMTポテンシャル | 3.6 Å | 3.6 Å |

これらは取り出した離散点での最小値である。293 Kの実測値は3.6147 Å。GFN1-xTBで得られた値のセルサイズ依存性は大きく、4原子セルで力や応力を正しく取り出せても、Cuの格子定数を定量的に予測できたとはいえない。金属の格子・表面エネルギーに使う際には、対象とする構造・物性についてスーパーセル収束性と参照法を確認する。[NIST Monograph 177, Table 1.2](https://nvlpubs.nist.gov/nistpubs/Legacy/MONO/nistmonograph177.pdf) ・ [ASE EMT実装](https://docs.ase-lib.org/_modules/ase/calculators/emt.html)

## バックエンドと材料の対応

| ブリッジ／タスク | 対象と入力条件 | 応力を用いる操作 | 今回確認した範囲 |
|---|---|---|---|
| tblite、GFN1/2-xTB | 孤立系、3方向周期のバルク、真空付き3方向周期スラブ。部分周期は拒否 | 3方向周期でセルMIN・圧力測定・等方NPT | 表の全11系の実計算。金属はスーパーセル依存性に注意 |
| g-xTB | 非周期分子。周期の結晶・表面・凝縮相には適用不可 | 非対応 | 分子での検証は[定常点](stationary.md)・[MD](md-cell.md)を参照 |
| RDKit MMFF94/94s、UFF | 閉殻の有限分子または有限分子の集合。明示した結合・形式電荷で単点・構造最適化（固定原子を含む）・MDを実行。孤立したポリマー鎖も指定できる | 非対応 | 分子の単点・固定原子を含むMIN・MDを確認。周期境界をまたぐ鎖、結合の生成・切断を伴う反応には使えない |
| 直接接続のUMA、omol | 非周期分子・有限鎖。電荷・多重度を指定 | 非対応 | 入力契約を検査。正式な重みでの実行は未検証 |
| 直接接続のUMA、omat | 3方向周期の無機材料。金属・イオン結晶が候補。欠陥・ガラス・界面は追加の精度検証が必要 | 3方向周期のセルMIN・圧力測定・等方NPT | ASEに置換した接続試験。UMAによる材料予測値は未測定 |
| 直接接続のUMA、omc | 3方向周期の分子結晶。永久鎖を持つ結晶や液体に対する精度は別途検証が必要 | 3方向周期のセルMIN・圧力測定・等方NPT | タスク選択・接続条件を検査。重みを使った検証は未実施 |
| 直接接続のUMA、oc20 | 触媒表面・吸着種用。面内2方向周期または真空付き3方向周期スラブ。OC20の学習対象には酸化物・陽に扱う溶媒が含まれない | 固定セル | MgO／水をoc20の検証例にはしていない。重みを使った検証は未実施 |
| 直接接続のUMA、oc22・oc25 | 酸化物の触媒表面（oc22）、触媒・溶媒界面（oc25）。UMA-S 1.2系で面内2方向周期または真空付き3方向周期 | 固定セル | モデル版・タスク・周期軸の入力検査。学習済み重みは未検証 |
| 直接接続のUMA、odac | MOFへのCO₂・水の吸着。3方向周期セル | 固定セル | 入力検査。学習済み重みは未検証 |
| llmlip.rs、MACE-MP-0b3 | 変換済みモデルが支持する元素と境界条件。MPTrj由来の材料用モデル | 選択したモデルが応力を返す場合に3方向周期のセルMIN・圧力測定・等方NPT | 実際の重みでCu、NaCl、水／MgO、シリカガラスを評価。Cuの[可変セルMINと短時間NPT](md-cell.md)も実行 |
| llmlip.rs、その他のモデル | 元素・電荷・スピン・境界条件・数値精度が個々の重み・head・実装で異なる | モデルの応力実装および3方向周期が必要 | MACEの試験値を他のモデルには外挿できない |
| LAMMPS、ASE EMT/LJ | Cu、液体Ar、シリカ、非晶性PEの比較・構造作製に使用 | 本表ではアプリ外の参照計算 | 個別の定量結果を本文に記した |

材料用UMAは電荷・多重度による電子状態の選択を扱わない。画面の0・1は入力上の既定値であり、ブリッジから材料タスクへ分子用のスピン情報は渡さない。異なるタスクは準拠する電子状態計算も異なるため、吸着・反応エネルギーを求めるときは比較する各構造に同じタスクを用いる。[FAIR Chemistryによるタスクの適用範囲](https://facebookresearch.github.io/fairchem/uma/) ・ [上流で検査する出力](https://facebookresearch.github.io/fairchem/regression-suite/)

## MACE-MP-0b3の予測値を元の実装と比較

配布重みのmediumモデルをllmlip.rsへ変換し、PyTorch版MACEとCPU・float64で比較した。各構造の先頭原子を(0.031, −0.014, 0.017) Å移動し、結晶の対称性により原子に働く力が一律にゼロになる条件を避けた。力は先頭原子のx座標±0.001 Å、応力は分率座標を保ったxx伸縮・xyせん断±0.0001のエネルギー中心差分でも検算した。[モデルの仕様](https://github.com/ACEsuit/mace-foundations) ・ [条件・ハッシュ・全計測値](mace-materials.json)

| 物質 | 元実装とエネルギーの差 (eV) | 元実装と力の最大成分差 (eV/Å) | 元実装と応力の最大成分差 (eV/Å³) |
|---|---:|---:|---:|
| Cu | 2.66×10⁻¹³ | 1.30×10⁻¹² | 1.75×10⁻¹³ |
| NaCl | 2.66×10⁻¹⁵ | 3.23×10⁻¹⁶ | 1.43×10⁻¹⁶ |
| 水／MgO(001) | 4.26×10⁻¹⁴ | 1.39×10⁻¹⁴ | 1.49×10⁻¹⁶ |
| 192原子のシリカガラス | 1.24×10⁻⁸ | 2.11×10⁻⁹ | 5.00×10⁻¹¹ |

4系での中心差分との最大差は力で3.07×10⁻⁵ eV/Å、応力で1.59×10⁻⁸ eV/Å³だった。実装間比較は変換後も元の予測を再現することを示す。酸化物への水の吸着エネルギーやガラスの実験構造を対象としたモデル精度は測定していない。

## 非晶質・液体の作製と構造検査

- **シリカ**では64組のSiO₂を密度2.202 g/cm³の周期セルに入れ、LAMMPSのVashishtaポテンシャルで4500 K、15 psの融解、20 psの4500→300 K冷却、固定セル緩和を実行した。2.05 Å以内のSi–O結合の平均距離は1.6214 Åで、Siは59/64個が4配位、Oは123/128個が2配位だった。残りはいずれも低配位である。GFN1-xTBへ切り替えた直後には最大力が6.84 eV/Åに達したため、この座標を同手法で最適化済みの構造として扱えない。[ポテンシャルと原著論文](https://www.ctcms.nist.gov/potentials/entry/1990--Vashishta-P-Kalia-R-K-Rino-J-P-Ebbsjo-I--Si-O/1990--Vashishta-P--Si-O--LAMMPS--ipr1.html)
- **非晶性ポリマー**では、独立に生成した3本のC₂₈H₅₈鎖を周期セルに配置し、AIREBOで700 Kでの圧縮・定積保持、300 Kまでの冷却、固定セル緩和を行った。最終密度は0.820 g/cm³。周期境界をまたぐ結合を含め、3本すべてで炭素数28、全Cが4配位、全Hが1配位だった。C–C–C–C二面角75個のうち、trans領域（120〜240度）は36個だった。短鎖・小セルであるため、高分子の絡み合い、ガラス転移温度、粘度の評価は対象外とした。[LAMMPS AIREBO](https://docs.lammps.org/pair_airebo.html)
- **液体Ar**では、108原子、密度1.250 g/cm³、シフトしたLennard–Jonesポテンシャル（ε=0.01032 eV、σ=3.405 Å、カットオフ8.5125 Å）を使った。10 psで140 Kから100 Kまで冷却した後、30 psの定積MDで重心移動を除いた平均二乗変位が58.72 Å²に達した。最後の構造の全ポテンシャルエネルギーはLAMMPSで−5.0464278 eV、独立したASE実装で−5.046427786 eVだった。同じ座標に対する異なるポテンシャルの絶対エネルギーは比較していない。[LAMMPS lj/cut](https://docs.lammps.org/pair_lj.html) ・ [ASE LennardJones](https://docs.ase-lib.org/_modules/ase/calculators/lj.html)

LAMMPSとASEのEMT・Lennard–Jones計算は、構造作製・比較用の外部計算である。アプリの周期古典力場バックエンドとして公開した機能ではない。UMA-Sの学習領域はタスクごとに異なり、同じ元素を含むだけではその材料に適したタスクを決められない。本作業環境には正式なモデル重みがなく、この11系でのUMAのエネルギー、力、応力、計算速度は未測定である。[FAIR Chemistry](https://facebookresearch.github.io/fairchem/) ・ [配布モデル](https://huggingface.co/facebook/UMA/tree/main/checkpoints)

## 入出力の修正と再現手順

ASEが孤立分子を書き出す際の `pbc="F F F"` は格子を伴わない。従来はこの正常な入力を読み込めなかったため、明示した3方向がすべて非周期であれば格子を省略できるよう修正した。周期方向がある場合は有効な格子が必要で、不正な個数・文字列は読み込み時に拒否する。配布した11系をフロントエンドで読み込み、各構造をXYZへ戻して原子順・座標・セルと5像の経路を比較した。

以下はリポジトリのルートで実行する。測定にはASE 3.30.0、tblite 0.8.0、LAMMPS 22 Jul 2025 Update 4、RDKit 2026.09.3を使用した。`singlepoints` のガラスとポリマーは他の単点より時間がかかる。

```bash
export OPENBLAS_NUM_THREADS=1 OMP_NUM_THREADS=1
node --test molecule-visualizer/tests/material-import.test.cjs
python -m unittest discover -s molecule-visualizer/tests -p test_material_systems.py -v
python molecule-visualizer/tests/benchmark_materials.py singlepoints
python molecule-visualizer/tests/benchmark_materials.py surface
python molecule-visualizer/tests/benchmark_materials.py copper
```

確定した比較には配布XYZを用いる。初期構造と熱処理から再生成する場合は以下の例を使う。`silica`、`polymer` にはLAMMPSのMANYBODYパッケージおよび付属のポテンシャルファイルが必要である。本検証環境では3種類とも配布XYZと同じ内容を再生成できた。長いMDの最終座標は数値ライブラリ・並列数・バージョンに依存する。

```bash
python molecule-visualizer/scripts/prepare-material-snapshot.py argon /tmp/liquid-argon.xyz
python molecule-visualizer/scripts/prepare-material-snapshot.py silica /tmp/silica-glass.xyz
python molecule-visualizer/scripts/prepare-material-snapshot.py polymer /tmp/polyethylene-disordered.xyz
```

MACE比較を再実行するにはPyTorch版の配布チェックポイントと、そのチェックポイントから変換したllmlip.rs形式の重みを用意する。

```bash
python molecule-visualizer/scripts/compare_mace_materials.py \
  --source-checkpoint /path/to/mace-mp-0b3-medium.model \
  --converted-model /path/to/mace-mp0b.e3rs
```


### UMAの周期系で追加した試験

FAIR Chemistry 2.26.0とPyTorch 2.13のCPU版で、UMAの小規模なネットワークに固定乱数種で初期化した重みを読み込んだ。Siバルク（8原子、omat）でNVE初期圧力とエネルギーの体積差分が0.001 eV/Å³以内で一致した。O/Cu(111)（13原子、oc20）では面内の格子並進によるエネルギー・力の差がそれぞれ0.0001 eV、0.0001 eV/Å以内であり、非周期軸方向の移動ではエネルギーが変化した。固定した下側2層がCI-NEBの全イメージで動かないことも検査した。Chromiumからそれぞれの構造を読み込み、タスクを明示的に選択し、実行結果にタスク名と重みのSHA-256が記録されるまでを確認した。これらは入出力・微分・周期処理の試験である。学習済みUMA-Sによる結晶の構造、吸着エネルギー、拡散障壁の精度は未検証である。

初期構造は[変位を加えたSi](../../examples/materials/uma-silicon.xyz)と[O/Cu(111)のfcc・hcp吸着点](../../examples/materials/uma-oxygen-cu111.xyz)に収録した。承認済み重みを用意した環境では `python molecule-visualizer/tests/benchmark_uma_periodic.py --model uma-s-1p2p1 --checkpoint /path/to/uma-s-1p2p1.pt --json uma-report.json` で、モデル配布元のチェックサム、力・応力の有限差分、構造緩和、固定層を含むCI-NEBを検査できる。[モデルの版とタスク](https://facebookresearch.github.io/fairchem/uma-changelog/)・[公式チェックポイント](https://huggingface.co/facebook/UMA)
