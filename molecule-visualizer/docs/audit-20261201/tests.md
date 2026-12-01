# テスト実施記録

リポジトリのルートからJavaScript全件とPython全件を実行し、別途Chromiumからローカルブリッジに接続した。試験用の解析関数、計算器を差し替えた通信試験、実バイナリ・学習済み重みによる推論はそれぞれ下表に明示する。

[テスト件数・スキップ名・Chromiumスクリプト名の記録](test-results.json)

## 試験の内訳

| 対象 | 確認した内容 | 結果 |
|---|---|---|
| 公開版の再現 | 基準コミットf3afedd、Python 3.12、ASE 3.30.0。任意モデルの環境変数は未指定 | JavaScript 232件成功。Python 295件中、失敗3件・エラー5件・スキップ20件。8件の失敗・エラーにNosé–Hoover鎖の初期化と既定熱浴の判定が関係した |
| 改善版のJavaScript | 形式変換、選択・編集・拘束、斜交セル、バンド、計算条件と結果、旧形式の入力 | 254件すべて成功 |
| 改善版のPython | 解析ポテンシャル、API・保存・復旧、外部ソフトの比較、実g-xTB・tblite・RDKit・llmlip.rs、実MACEとAnySolv | 332件中329件成功、失敗0件、スキップ3件。スキップの内訳は下記 |
| Chromium E2E | 25本の操作・統合試験と2本の既存描画性能比較を実行し、全27本が正常終了 | 初期構造の読込、拘束・経路・力場選択、未確定の設定値、ジョブ送信、結果の表示・適用・保存を通常の操作で確認 |
| 単体スイートと別の材料ベンチマーク | 11種類の構造をtbliteの2アダプターで評価。4系の学習済みMACEを元のPyTorch実装・中心差分と比較 | [物質・計算法ごとの結果](materials.md)、[tblite計測値](tblite-materials.json)、[MACE計測値](mace-materials.json) |
| 原著・独立実装の直接比較 | ASE NEBの接線・投影力、ASEセルフィルター、geomeTRICとSellaのNH₃鞍点、pysisyphusとSellaのNH₃ IRC、RDKit直接API、ASEスラブ | [分子](stationary.md)／[経路](paths.md)／[MD・セル](md-cell.md)／[構造作成](ui.md) |

Pythonの全件実行で使うllmlipの小型H/Oモデルは合成データの検査用である。その条件でスキップする「学習済みモデルによる水のMIN」は、別にMACE-MP-0b3の実重みを指定して実行した。6ステップで可動原子の最大力は0.003685 eV/Å。ここで確認したのはジョブが収束することと力の数値で、分子用に訓練されたポテンシャルとの精度比較はしていない。

UMAの孤立水と周期材料を扱う実モデル試験は、承認済み重みが利用できなかったため未実行である。モデル選択、電荷・スピン、応力の向き、セル更新、状態の再利用を試験用計算器で検査した。材料タスクの画面では、omatでCuの単点と等方セルMIN、omcでドライアイスの単点とセル更新、oc20で固定セルの単点と応力計算の入力拒否を確認した。このE2Eの力とエネルギーにはASE EMTを使い、結果JSONに試験用計算器の使用を記録した。[上流のUMA回帰試験](https://facebookresearch.github.io/fairchem/regression-suite/)

GitHub ActionsにはNH₃の独立ソフトとの比較、POSCARを使う実計算、スラブ作成、材料用UMAの通信試験、RDKit単点・MINを追加した。上記の成功件数は作業環境で得た。リモートのワークフローは起動していない。

## 再実行する環境

Python 3.12、ASE 3.30.0、tblite 0.8.0、Sella 2.6.0、geomeTRIC 1.1.1、pysisyphus 1.0.0、RDKit 2026.09.3を使った。MACEの比較にはPyTorch 2.8.0 CPU、MACE 0.3.16を使用。g-xTBは公式v2.0.1のLinux版xtb 6.7.1、llmlip.rsはソース版 `6bfb0418cc5aba0a13416fd783994fa82552cc34` のCPU拡張。ブラウザはChromium 158のヘッドレス実行。ここには実CUDA・Intel XPU、Windowsネイティブ、Safari、モバイル実機の検証結果は含めていない。

```bash
# リポジトリのルートで実行
python -m pip install -r molecule-visualizer/local-engine/requirements.txt 'tblite>=0.4,<1' 'sella>=2.6,<3' rdkit
node --test molecule-visualizer/tests/*.test.cjs
OMP_NUM_THREADS=1 OPENBLAS_NUM_THREADS=1 python -m unittest discover -s molecule-visualizer/tests -p 'test_*.py' -v
```

| 任意検証 | 有効化する方法 |
|---|---|
| 実g-xTB | 実行ファイルへの絶対パスを `GXTB_TEST_BINARY` に設定。ダウンロード元・アーカイブハッシュは[CI手順](../../../.github/workflows/molecule-test.yml)に記載 |
| 実llmlip.rs | [CPU版導入手順](../../local-engine/README.md#llmlip-cpu)に従ってネイティブ拡張を用意。H/O試験は `LLMLIP_TEST_MODEL`、応力契約は `LLMLIP_STRESS_TEST_MODEL`、実MACEのセルMIN・MDは `LLMLIP_TEST_MACE_MP` に各モデルのパスを設定 |
| 実AnySolv | `anysolv[ase]==0.1.0` とPyTorchを導入し、`ANYSOLV_TEST_MODEL=model_compact` を指定。単独補正のエネルギー・力を有限差分で照合。UMAと組み合わせた実重みの検証は別途必要 |
| 実UMA | [公式配布元](https://huggingface.co/facebook/UMA)で承認された重みを使えるFAIR Chem環境に `UMA_TEST_MODEL` を設定。分子・材料の試験がスキップされず実行されることを確認 |
| 構造と参照アルゴリズム | geomeTRIC・pysisyphusを同じ環境に追加し[分子の再現手順](stationary.md)を実行。シリカ・ポリマー・液体の再作製は[材料の手順](materials.md) |
| Chromium | PlaywrightとChromiumを導入し、`python molecule-visualizer/scripts/preview.py` を起動。各機能のE2E名・個別依存・実行順は[CI設定](../../../.github/workflows/molecule-test.yml)を参照 |

## 判定基準

- 経路の成功には、選んだ自由度についての収束と意図した反応経路の対応が必要となる。CI最高像、虚振動の本数、経路分類、未収束理由を個別に残した。
- 力はエネルギーの負の座標微分、応力は分率座標を保ったセルひずみに対するエネルギー微分として確認した。力場・MLIPの実装間一致から実験物性の誤差は推定できない。
- 動力学では、MDステップを半分にしたときのエネルギードリフト、熱浴が使う自由度、セル体積の試行、保存フレームの時刻・速度・圧力を確認した。短時間NPTの体積変化と平衡体積の推定は区別した。
