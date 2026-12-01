# 画面操作・構造構築・固定結合力場の監査

## 再現した不具合と修正

| 操作・症状 | 原因と修正 | 確認 |
|---|---|---|
| 固定原子を含むセルを複製すると、固定対象が「削除済み」になる | 元セルを含む全コピーに新IDを振っていた。原点側のコピーで原IDを維持し、全XYZ固定・方向固定を複製先IDに展開。原子団、剛体、内部座標の拘束で周期像の対応が曖昧な場合は説明を表示して停止 | Node単体、Chromiumの固定→複製→Undo/Redo→再読み込み |
| 周期境界を横切る明示結合が同一タイル内の遠い原子を結び、削除済み表示結合が復活 | 元の結合の周期像シフトを複製先のタイル番号に反映。削除した結合も複製範囲で抑制。旧構造のエネルギー、振動変位、構造列への参照を削除。合計電荷を反復数倍し、スピン状態の結合が未指定の開殻系は停止 | 2倍超格子で明示二重結合の両端、次数、削除結合、固定原子を照合 |
| 範囲選択モードでも「左ドラッグ：表示回転」と表示 | モードごとに説明を更新し、原子固定パネルから範囲選択に切り替えて描画領域へ移動できるようにした。固定番号の照合をIDの集合・番号表で行う | NaClの最下層を実際にドラッグし、固定番号を確認 |
| 結晶方位を指定したスラブ作成の入力がない | 3Dバルクから整数Miller指数、格子周期数、上下の真空幅、面外PBCを指定。整数基底変換で原子数を保ち、法線をZ軸へ回転。ダイアログ内で不正入力の理由を表示 | 独立なASE比較とChromium E2E |
| RDKitはMD以外で力場を選べない | ローカルサービスの機能通知、入力検査、力場選択、グラフの受け渡し、結果の復元を単点・MINに拡張。複数構造では結合・形式電荷を照合。MDのみ対応する旧接続は既存の選択に戻る | ネイティブRDKitと通常ジョブ経路、Chromium |

## 数値・操作の確認範囲

- **スラブ幾何**。ASE 3.30.0の `ase.build.surface` と独立に実装したJSの結果を比較。慣用セルのCu(111)、NaCl(110)、三斜晶のモデルSiO(2 −1 1)を各3周期・片側7.5 Åで作成。元素対応、面積、各原子の高さが一致し、高さは絶対許容差10⁻⁹ Å、全原子対の面内最小像距離は10⁻⁸ Åで一致。追加の解析解テストでは斜交セルの5方向について d(hkl) と面積を照合。NaCl(111)の陽・陰イオン層の交互配列と、部分占有率・質量の保持を確認。[ASE公式の表面構築アルゴリズム](https://docs.ase-lib.org/_modules/ase/build/general_surface.html)
- **RDKit**。閉殻水分子の2構造を通常ジョブとして計算し、MMFF94、MMFF94s、UFFで直接生成したRDKit力場のエネルギー（元単位kcal/mol）と勾配を比較。力の符号と換算を含め、エネルギーは小数7桁、力は絶対許容差2×10⁻⁶ eV/Åで一致。酸素を固定したL-BFGSを各モデルで実行し、固定座標を維持して最大力5×10⁻⁴ eV/Å未満に収束。独立のRDKit極小化エネルギーと小数6桁で一致。反応性、表面、励起状態、バルク物性の精度を測る試験ではない。[RDKit公式の力場API](https://rdkit.org/docs/source/rdkit.Chem.rdForceFieldHelpers.html)
- **画面・入出力**。ChromiumでNaClの切断面作成、矩形固定、スーパーセル、Undo/Redo、再読み込みを操作。既存の `import-browser.cjs` はGRRM共通固定原子、複数ファイル読込の原子性、ORCAの外部XYZ、GRO入力、セル消去前後の保存と復元を確認。`constraints-browser.cjs` では実際のtbliteを使い、未確定の入力欄の値が送信時に反映されること、固定原子つきMIN・AFIR・緩和スキャン、結果JSON、一括計算、旧サービスへの拒否を確認。
- **レンダラー**。`performance-browser.cjs` で1000原子の連続描画要求の統合、画面上の原子選択、選択変更後の座標不変性と表の再利用を確認。下表は各フレームでカメラを回転させ、Canvas描画関数を同期呼出しした時間。画像提示までの遅延、GPUの実描画FPS、携帯端末の体感速度は未測定。

| 原子数 | 距離推定した結合 | 矩形で全選択した原子数 | 描画時間中央値 | 95パーセンタイル |
|---:|---:|---:|---:|---:|
| 500 | 1280 | 500 | 5.5 ms | 7.9 ms |
| 1000 | 2800 | 1000 | 10.6 ms | 13.8 ms |
| 2000 | 5800 | 2000 | 14.1 ms | 23.2 ms |

Chromium 158.0.8127.0 headless、1400×1000、deviceScaleFactor 1、面内周期の炭素格子。ウォームアップ5回の後に20回計測。端末負荷と結合数で値は変わる。編集・読込の上限2000原子と、サービスへの計算投入の上限500原子は別々に適用される。

## 再現手順

リポジトリのルートで既定のPython・Node依存関係とRDKit、Playwright Chromiumを用意する。

```sh
node --test molecule-visualizer/tests/surface-builder.test.cjs molecule-visualizer/tests/periodic.test.cjs
python molecule-visualizer/tests/test_surface_builder_ase.py
python molecule-visualizer/tests/test_rdkit_stationary.py
node molecule-visualizer/tests/rdkit-stationary-browser.cjs
```

`python molecule-visualizer/scripts/preview.py` を起動した状態で、別の端末から `node molecule-visualizer/tests/surface-browser.cjs` および `node molecule-visualizer/tests/benchmark_surface_ui.cjs` を実行する。

## 未確認・制限

一般の表面再構成、終端の総当たり、極性面の安定性、対称スラブ、電荷補償は未検証。分子結晶・ポリマーで明示した結合を切断する処理、方向拘束の座標系変換、開殻バルクの自動スピン割り当ては実装対象外。熱力学的に安定な表面を決めるには別途終端、厚さ、真空幅、バックエンドの収束と妥当性を調べる必要がある。ネイティブiOS/Androidのタッチ、長時間のGPU描画とメモリ推移、複数ブラウザーの比較は今回実施していない。
