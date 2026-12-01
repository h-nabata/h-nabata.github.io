# 分子動力学とセル緩和の監査

Python 3.12、ASE 3.30.0、tblite 0.8.0、RDKit 2026.09.3で実行した。測定値は各入力のポテンシャルに対するものであり、実験の物性値との比較は行っていない。

## 再現した問題と変更

- ASE 3.30.0ではNosé–Hoover鎖の初期化引数が自由度 `ndof` になった。旧ブリッジは原子数引数 `num_atoms_global` の有無で機能を判定したため、既定の熱浴がLangevinに変わり、鎖を明示した計算は入力エラーになった。利用できる引数を調べ、現行版では自由度を、旧版ではそれに対応する原子数を渡す。ASE 3.25.0と3.30.0の双方で、混合質量の調和系の相対座標・速度をASEの積分結果と比較した。[ASEの鎖実装](https://docs.ase-lib.org/_modules/ase/md/nose_hoover_chain.html)
- これまでMDで全成分原子固定を指定できなかった。NVE・NVTの固定セルに対応し、全原子から力を求めて可動原子だけを積分する。乱数、質量、運動量、熱浴の自由度も可動原子にそろえた。固定原子は周囲と力を交換するので、可動原子の重心並進を差し引かない。非ゼロの固定原子初速度、固定原子を含むNPT、固定原子を含む圧力記録は入力時にエラーとする。旧ブリッジでは新しい固定MDを実行できない旨を画面に表示する。
- 可変セル緩和の試行がすべて失敗したときに、バックエンドが返した理由を消して「更新が停滞」とだけ報告していた。最後に評価できた構造を維持し、最後の試行エラーを原因付きで伝える。SCF失敗を注入し、開始点以後に未評価のチェックポイントが加わらないことを確認した。
- UMAの応力を使うセル最適化、圧力記録、NPTは無機結晶の `omat` と分子結晶の `omc` に限った。llmlip.rsでエネルギーを微分できても、吸着系の `oc20` は応力を教師データとしていない。バックエンドの機能一覧・ジョブ受付・ブラウザの選択肢をヘッド単位で照合した。スラブの真空層を含む3次元応力はセル体積に依存するため、真空幅を等方圧力浴で変えて得た体積から表面物性を評価できない。[FAIRChemの未学習微分の解説](https://github.com/facebookresearch/fairchem/blob/main/docs/core/common_tasks/ase_calculator.md)・[OMC25の応力ラベル](https://huggingface.co/datasets/facebook/OMC25)
- MDは座標・速度・熱力学量を同じ時刻で保存する。中断直前に力計算が失敗した場合は、最後に完了したステップを途中結果に残す。履歴からのMD再実行は初期入力から始まる。熱浴の運動量や乱数発生器の内部状態を含む途中ステップからの厳密再開は未実装。

## 手法別の検証結果

| 対象 | 実行した試験 | 結果 |
|---|---|---|
| NVE | H₂Oの24 fs軌跡を0.5、0.25 fsの2通りで積分。各軌跡の初期値からの最大エネルギー偏差 | g-xTBは0.001597、0.0004007 eV、GFN2-xTBは0.001549、0.0003904 eV、MMFF94は0.001234、0.0003270 eV。調和模型では刻み半減で偏差が4分の1になり、速度反転で初期座標を再現 |
| 固定原子NVE | ASE EMTのCu₂について一方を固定し、独立にASE FixAtomsとVelocityVerletを適用。80ステップを各時刻で比較 | 座標は絶対許容誤差10⁻¹² Å以内。固定点に非ゼロの反力を得ながら固定座標は全フレーム不変 |
| 周期固定原子NVE | GFN2-xTBのSiダイヤモンド2原子基本胞で1原子を固定。0.25 fs × 12ステップ | 3 fsの最大エネルギー偏差1.63×10⁻⁷ eV。可動原子は0.01 Å以上移動し、固定点は不変 |
| Nosé–Hoover鎖 | 調和二体系の相対座標を換算質量1粒子系に写してASEと120ステップ比較。MDで固定原子を含む試験も実行 | 相対座標10⁻¹² Å、速度10⁻¹³ Å/fsの許容誤差内。MMFF94水の8 ps計算で2–8 psの平均温度304.57 K（設定300 K） |
| Bussi・Langevin | 調和模型で運動・ポテンシャルエネルギーの分布を検査。固定原子を含むNVTで速度と温度の自由度を確認 | Bussiを用いたMMFF94水の2–8 psの平均温度275.55 K。Langevinで静止状態から加熱した水の1–5 psの平均温度291.25 K（ともに設定300 K）。短い軌跡の平均値である |
| 等方MC圧力浴 | 理想気体2粒子、目標2,000 bar、30,500ステップ。対数体積の試行と拒否時の座標・力・応力の復元を検査 | 規格化体積 βPV の平均2.940、分散3.039（解析値はいずれも3）。重心運動除去なしで平均2,064 bar、ありで2,067 bar。Si基本胞の実GFN2-xTBでもセル変化、保存、再生を確認 |
| セル最適化 | 全6ひずみを持つ4原子FCC Cuにせん断を加え、2 GPaでEMTのエンタルピーを最小化。ASE FrechetCellFilter + BFGSと独立に比較 | 最終セル体積45.59886944 Å³、ASE 45.59887002 Å³。ブリッジの最大残留応力1.38×10⁻⁸ eV/Å³。既存試験では実GFN2-xTBのセル微分を中心差分と照合 |
| 実MACE-MP-0b3 mediumのセル最適化・NPT | llmlip.rsの実モデルでFCC Cuの4原子セルを等方緩和。元の格子から同じモデルをASE FrechetCellFilterとBFGSにも接続し、別の座標系・最適化器で比較 | 最終体積47.20435530 Å³、ASE 47.20434313 Å³。残留応力2.10×10⁻⁷ eV/Å³。その構造から300 K、1 bar、0.25 fs × 6のNPTで体積試行6/6回採択、体積47.35218850 Å³。短時間の動作確認である |
| ブラウザ統合 | Chromiumでg-xTBのNVE、RDKitのNVT 3条件、tbliteのNPT・NVTを実行し、ジョブ送信、保存フレーム、結果JSON、拡張XYZと再生を検査 | 6条件とも11ステップ、2.75 fs、4フレーム。酸素を固定したMMFF94水のBussi NVTは自由度6、酸素の速度と変位は全成分0 |

圧力は圧縮が正の規約で、3次元セルの応力のトレースに速度から求めた運動項を加える。等方MCでは対数体積の対称試行に対し、対数採択比に $(N+1)\log(V'/V)$ を使う。位置座標のヤコビアンが $N$、変数変換 $dV=V\,d\log V$ が残りの1に相当する。LangevinはBAOAB分割、Bussiは確率的速度スケーリング、Nosé–Hoover鎖はASE実装を使う。セル最適化では全ひずみの行列指数のFréchet微分を明示的に評価し、原子力と許した変形に投影した応力の両方で収束を判定する。[ASEのMD仕様](https://docs.ase-lib.org/ase/md.html)・[Bussiらの原論文](https://doi.org/10.1063/1.2408420)・[ASEのセルフィルター](https://docs.ase-lib.org/ase/filters.html)

## 検証範囲と再現方法

固定原子NVE・NVTは全成分固定に限る。異方的セルの動力学、固定層を含むNPT、MDの距離拘束やボンド拘束は扱っていない。古典力場・電子状態計算・学習ポテンシャルをまたぐ圧力精度や、長時間の平衡密度、輸送係数をこの短時間比較から推定することはできない。g-xTBはxtb 6.7.1の対応バイナリを明示して実行した。UMAの重みを読み込んだMDはこの試験群には含まれない。

リポジトリルートから次のコマンドで数値試験とブラウザ試験を実行できる。ブラウザ試験にはPlaywrightとChromium、指定した各ポテンシャルのPythonパッケージが必要になる。PYTHONにはブリッジに使うPython実行ファイルを指定する。

```sh
OMP_NUM_THREADS=1 OPENBLAS_NUM_THREADS=1 python -m unittest discover -s molecule-visualizer/tests -p 'test_*md*.py' -v
python -m unittest discover -s molecule-visualizer/tests -p 'test_cell_ase_reference.py' -v
# 実際のMACE-MP-0b3 mediumの変換済み重みを使う
LLMLIP_TEST_MACE_MP=/path/to/mace-mp0b.e3rs python -m unittest discover -s molecule-visualizer/tests -p test_llmlip_cell_md.py -v
node --test molecule-visualizer/tests/md-ui.test.cjs
node molecule-visualizer/tests/md-browser.cjs rdkit tblite
# g-xTB対応バイナリがある場合
GXTB_TEST_BINARY=/path/to/xtb node molecule-visualizer/tests/md-browser.cjs gxtb
```
