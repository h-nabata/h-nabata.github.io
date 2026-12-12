# 外部エンジン連携と経路緩和

## CI-NEBとCI-Stringの高速化（1.27.0）

[bridge.py](./bridge.py)を更新し、実行中のブリッジを終了して同じ設定で起動し直してください。経路の更新方法は自動的に切り替わります。Linuxでg-xTBを使用する場合、利用可能な環境ではpidfdで子プロセスの終了を検知します。非対応環境では従来の時間制限付き待機に戻ります。タイムアウト時は子プロセスを停止し、終了を確認します。

登坂ノードに厳しい力の条件を課す場合は、CI-NEBまたはCI-Stringの「数値条件・アルゴリズム」で「登坂ノードの力の収束閾値」を指定します。例として経路全体を0.05 eV/Å、登坂ノードを0.01 eV/Åにする場合は、ジョブに `"fmax": 0.05, "ciFmax": 0.01` を指定します。空欄なら `ciFmax` は送信されず、従来どおり `fmax` が両方に適用されます。旧版のブリッジでは個別の閾値を使えません。

内部状態を引き継ぐ再開には同じバージョンと計算条件を使用します。旧版の結果を新版で計算する場合や閾値を変更する場合は、保存した経路を開いて新規ジョブを実行してください。[更新方法と収束条件](../AFIR.md)と[実測値](../AFIR-VALIDATION.md)も参照してください。

## FIREでの衝突回避と適応経路計算の再開（1.26.1）

通常のFIREでMINまたはAFIR-MINを実行する場合、試行構造で0.1 Å未満の原子対があれば変位を縮小します。7回の縮小でも衝突する場合は停止するため、最後の評価済み構造と固定条件を確認してください。内部座標や剛体などの拘束付き最適化は別の処理を使います。

適応的CI-NEB・Stringでステップ上限に達した時点でノード追加の判定が残っている場合、同じ環境で最適化状態を再開すると、次の更新前に判定を行います。保存時と同じバージョンのブリッジが再開に必要です。以前の版の計算を新しい版へ移す場合は、保存済みの構造を新規入力として使ってください。

## RDKitで2D構造から配座を探索する（1.26.0）

Ketcher・ReShikiの構造式やSMILESから、手元のPCで複数の配座を生成して比較できます。ブラウザ内で生成する場合は、追加のインストールは不要です。

ローカルの配座探索を使う場合は、[bridge.py](./bridge.py)を更新し、同じPython環境にRDKitを導入してサービスを再起動します。初めて使う場合は、このディレクトリで次のコマンドを実行してください。

```sh
python -m pip install -r requirements.txt "rdkit>=2024.3"
python bridge.py --engine rdkit --allow-origin https://h-nabata.github.io
```

既に別のエンジンでサービスを使っている場合は、RDKitを追加した環境で従来の起動コマンドを使えます。ReShikiの変換用実行ファイルは不要です。サービスに再接続し、作図画面の「3D生成」で「ローカルRDKitで配座探索」を選び、配座数を指定して生成します。初回は専用プロセスの起動に時間がかかります。連続操作では同じプロセスを再利用し、最後の処理から約60秒で終了します。

認証済みの `GET /api/info` で `drawing3D` が有効なとき、`POST /api/drawings/3d` は `{"smiles":"CCCCCCCC","conformers":8}` または `smiles` を `mol` に替えたJSONを受け付けます。MOL V2000・V3000は256 KiB、分子名や拡張情報を含まないSMILESは8 KiBまでです。共有結合でつながった1分子を指定してください。水素を補った後の原子数は2〜256、配座数は1〜32（既定8）です。ラジカル、ダミー原子、検索用のクエリ構造、未展開のSグループには対応していません。

入力は生成を実行したときにlocalhostへ送られます。ブリッジは構造や結果を計算ジョブの履歴に保存しません。結果には水素を明示したMOL V3000、使用した力場、配座数、収束状態、選択した配座のエネルギー（kcal/mol）が含まれます。[選択規則とエラー時の扱い](../AFIR.md)・[検証例](../AFIR-VALIDATION.md)

## 構造最適化と経路緩和の更新（1.25.0）

[bridge.py](./bridge.py)を更新し、サービスを再起動してからブラウザで再接続してください。追加の依存パッケージはありません。

段階最適化で、指定したステップ数の間に力が減少したかを判定する処理を修正しました。MINと緩和スキャンなどでは、曲率がゼロに近い場合や負の場合にBFGS・L-BFGSの更新を見送ります。経路緩和では座標が変わらなかったノードの再評価を省き、複数の中間点を追加する際は既存の並列評価設定を使います。[計算手順と失敗時の扱い](../AFIR.md)・[検証条件と結果](../AFIR-VALIDATION.md)

## 分子動力学とRDKitの古典力場（1.21.0）

`bridge.py`を1.25.0、ASEを3.25以降に更新・再起動して接続します。g-xTB、tblite、UMA、llmlip.rsでNVE・NVTを実行できます。NVTの既定熱浴はNosé–Hoover鎖で、BussiとLangevinも選択できます。3方向周期のtblite、応力に対応するllmlip.rsモデル、UMAのomat・omcでは、NPTまたは固定セルでの圧力記録も利用できます。RDKit接続では、同じPython環境に `python -m pip install rdkit` で追加し、`python bridge.py --engine rdkit --allow-origin https://h-nabata.github.io` で起動します。[MDの操作と力場の選び方](../MD.md)

## 1.16.0への更新とCPU配分

新しい`bridge.py`を保存し、サービスを再起動・再接続してください。依存パッケージの追加はありません。`--threads`は総CPUスレッド数、`--workers`は独立評価の上限です。たとえば`--threads 8 --workers 4`なら、単一MIN／AFIR／TS／IRC／スキャンと1構造の単点は8スレッド、2構造の単点は2評価×4スレッド、4構造以上の経路・振動は最大4評価×2スレッドに配分します。MIN＋振動の併用時は振動側の同時評価数に合わせた固定配分です。UMAは従来どおり1ワーカーです。

spawn前からBLAS等の環境変数を設定し、起動直後のimportにも反映します。llmlipの常駐プロセスはモデル・精度等に加えて実際のRayonスレッド配分も照合し、配分が変わると再生成します。同じ配分の連続ジョブは重みを再利用します。結果JSONの`performance.evaluationWorkers`・`threadsPerEvaluation`と`provenance.cpuPlan`で配分を確認できます。旧履歴の閲覧・保存は維持しますが、bridge版が変わるため、旧版との厳密な内部状態再開は同一環境チェックで拒否されます。その場合は保存構造を新しい入力として実行してください。

計算精度や閾値は変更していません。モデル・原子数・CPUによって並列化が遅くなる場合もあるため、同じ入力で`workers=1`との実測を比較してください。ブラウザ側の表更新・構造比較・円錐角、ModelF結果処理の改善と測定値は[検証記録](../AFIR-VALIDATION.md)に記載しています。

IRC、履歴保存・再開、モデル常駐・キュー、内部座標拘束・スキャン、自動ノード追加、診断、熱化学、構造比較の操作と計算上の条件は[反応経路・計算管理・解析](../RESEARCH.md)にまとめています。

Molecule Studioの「外部エンジン / 経路緩和」から、このPCで動く **tblite / g-xTB / RDKit / UMA / llmlip.rs（CPU・β版）** を利用できます。ユーザーが起動した `bridge.py` が計算を仲介します。GitHub Pagesに計算サーバーや座標をアップロードする必要はありません。

<a id="llmlip-cpu"></a>
## llmlip.rs（CPU・β版）

bridge.py 1.15.0で追加した暫定接続です。[llmlip.rs](https://github.com/mizukami-group/llmlip.rs)のソース公開版`6bfb0418cc5aba0a13416fd783994fa82552cc34`を対象にしています。上流にはPython/PyO3 APIとASEアダプターがあり、エネルギーと保存力（エネルギーの負の勾配）を一度の呼び出しで取得できます。本接続は`llmlip.Model.predict()`を直接呼び、既存のASE・AFIR・経路緩和へ渡します。CLIは1評価ごとにモデルを読み直すため、自動フォールバックには使用しません。

### CPU版の導入

Linux / WSL2、Python 3.12を推奨します。Rust 1.89以上、C/C++コンパイラとリンカーを事前に導入してください。次は専用のPython環境を使う例です。`maturin develop`は仮想環境内で実行します。

```bash
git clone https://github.com/h-nabata/h-nabata.github.io.git
git clone https://github.com/mizukami-group/llmlip.rs.git
cd llmlip.rs
git checkout 6bfb0418cc5aba0a13416fd783994fa82552cc34
python3.12 -m venv .venv
source .venv/bin/activate
python -m pip install 'maturin>=1.9,<2'
python -m pip install -r ../h-nabata.github.io/molecule-visualizer/local-engine/requirements.txt
maturin develop --release --locked --manifest-path crates/llmlip-py/Cargo.toml --features parallel
python -c "from llmlip._llmlip import Model; print('llmlip native CPU binding OK')"
```

`Cargo.lock`を保持してください。`parallel`はRayonによるCPU並列処理を有効にします。上のビルドにはPyTorch・CUDA・外部BLASは不要です。`--all-features`や`apple-metal`は指定しません。本接続はMetal関連の実行設定も無効にします。Windowsネイティブ／macOSのビルド・実機試験は別途必要です。Python 3.10の場合はrequirementsに含まれる`tomli`も必要です。

TS・IRCを使う場合だけ、同じ環境へ追加します。

```bash
python -m pip install 'sella>=2.6,<3'
```

### モデルの取得・配置

学習済みモデルの重みは同梱していません。上流の[変換手順](https://github.com/mizukami-group/llmlip.rs/blob/6bfb0418cc5aba0a13416fd783994fa82552cc34/converters/README.md)と各モデルのライセンスを確認し、チェックポイントを取得して`.e3rs`へ変換してください。変換時に必要となるPyTorchやモデル固有ライブラリは、推論用とは別の環境に導入できます。

```bash
python converters/convert.py list
python converters/convert.py info uma-s-1p2
# 利用条件の確認・必要な承認・チェックポイント取得後、変換用環境で実行
python converters/convert.py convert uma-s-1p2 \
  --checkpoint /absolute/path/uma-s-1p2.pt \
  --out /absolute/path/models/uma-s-1p2.e3rs --accept-license
```

`.e3rs`は通常、`manifest.toml`と重み・モデル記述ファイルを含むディレクトリです。変換結果を丸ごと保存し、運転中は内容を変更しないでください。PyTorchの`.pt`や`.model`をそのまま指定することはできません。モデルのロード成功や対応元素一覧は、その元素を含む任意の化合物・反応に対する精度保証ではありません。

本接続で実チェックポイントまで検証したモデルはMACE-MP-0b3 mediumです。材料用モデルであり、分子反応の正確さを保証するものではありません。[公式配布元](https://github.com/ACEsuit/mace-mp/releases/tag/mace_mp_0b3)の`mace-mp-0b3-medium.model`を取得後、上流の[専用変換手順](https://github.com/mizukami-group/llmlip.rs/blob/6bfb0418cc5aba0a13416fd783994fa82552cc34/converters/README.md#分離後の変換確認)を使います。今回の変換環境はMACE 0.3.16・e3nn 0.4.4・PyTorch 2.8.0 CPUです。専用スクリプトはMACEのソースcheckoutと、その隣の`mace.PINNED_COMMIT`にcheckoutのcommit IDも要求します。

```bash
# llmlip.rsディレクトリ内。変換用Python環境で実行する例
git clone https://github.com/ACEsuit/mace.git /absolute/path/mace
git -C /absolute/path/mace checkout 4d2da09413ac1407f37cdbb6b81fa28e4c15655e
git -C /absolute/path/mace rev-parse HEAD > /absolute/path/mace.PINNED_COMMIT
python tools/reference/generate_mace_fixtures.py \
  --mace-dir /absolute/path/mace \
  --e3nn-compat-path /absolute/path/conversion-env/lib/python3.12/site-packages \
  --artifact /absolute/path/mace-mp-0b3-medium.model \
  --emit-mp0b-runtime-model \
  --mp0b-runtime-model-out /absolute/path/models/mp0b.e3rs
```

推論用環境に戻して`--llmlip-model mace-mp0b=/absolute/path/models/mp0b.e3rs`で登録します。他の系列の学習済み重みは本接続では未実測です。能力情報に合致しても、利用前に単点・数値勾配と元実装との比較を行ってください。

接続試験だけなら上流同梱の`examples/model.e3rs`を指定できます。これはH/O用の**人工モデルであり、科学計算には使用できません**。UIと結果JSONにも検証用と表示・記録します。

### 起動・選択

前の仮想環境を有効にしたまま、実在するモデルの絶対パスを指定します。

```bash
python ../h-nabata.github.io/molecule-visualizer/local-engine/bridge.py \
  --engine llmlip \
  --llmlip-model my-model=/absolute/path/models/my-model.e3rs \
  --threads 8 --workers 1 \
  --allow-origin https://h-nabata.github.io
```

`--llmlip-model other-model=/absolute/path/other.e3rs`を追加すれば複数モデルを登録できます。IDは英数字・`_`・`-`の1〜64文字です。起動時に順にモデルを開いて実装能力を確認し、読み込めないモデルは選択不可にします。利用可能なモデルがゼロならサービスを起動しません。モデルの絶対パスや任意のコマンドはHTTP入力として受け付けません。

画面の計算エンジンで「llmlip.rs（CPU・β版）」を選び、起動時のURL・Tokenで接続してください。モデル・head（モデル内の出力対象）・精度・CPUスレッド数を選べます。エンジンの切替は対応する`--engine`で起動したローカルサービスへの接続で行います。ブラウザがPythonプロセスを起動することはありません。

| 設定・機能 | llmlip.rs接続の扱い |
|---|---|
| 対応モデル | 登録した`.e3rs`を実際にロードし、`capabilities()`からエネルギー・力・対応元素・精度・headを確認。上流の全チェックポイントに対応するわけではありません。未知のモデル形式は無効化。 |
| 単位・原子順 | 座標・セルはÅ、エネルギーはeV、力はeV/Å。原子番号を既存の元素検証へ通し、File-order順の元素記号とfloat64の座標配列を渡します。力の符号反転や原子単位からの再変換はしません。 |
| 電荷・スピン | ORBの必須条件、UMAの`omol` headには全電荷と多重度`2S+1`を渡します。それ以外は電荷0・多重度1だけを受理し、モデルへは未指定とします。これは一重項を計算で識別するという意味ではありません。 |
| 周期境界 | 検証対象ソースのモデル別対応表に従い、固定セルの非周期／部分周期／3方向周期を検査。UMA `omol`は非周期限定。各予測時のRust検証も有効。セルがカットオフに対して小さい場合はエラー。 |
| MIN・AFIR・CI-NEB・LUP | 既存の共通計算インターフェースを使用。AFIRの人工項を物理ポテンシャルと区別。CI-NEB・LUPの端点条件は共通。 |
| TS・IRC・振動解析 | float64対応モデルで使用。TS・IRCはSellaを追加。有限差分の座標幅・収束条件は既存設定を使用し、float32では無効化。 |
| セルと圧力 | 3方向周期かつ選択したモデル・headが応力に対応する場合、可変セルMIN、圧力記録、等方NPTを選べます。MACE-MP-0b3ではCuの体積とASEによるセル最適化の結果を比較しました。UMA系列の応力はomat・omcに限定します。 |
| 組み合わせ | llmlip接続でのModelFとAnySolvの併用は未対応です。 |
| CPUスレッド | `--threads`は1〜64、画面からはその上限以内。変更時は常駐プロセスを再生成し、初回だけ固定されるRayon設定を確実に更新。 |
| 並列評価 | `--workers`は1〜min(8, threads)。単点の構造列・CI-NEB/LUP・振動解析で既存の並列評価器を利用。モデル重みは共有、各入力は独立。1.16.0以降は利用可能な構造数に合わせて実ワーカー数を減らし、Rayonを`threads // evaluationWorkers`、BLAS/OpenMPを1に設定。単独評価では総スレッドを使う。必ず速くなる設定ではないため、まずworkers=1で比較。 |
| 常駐・履歴 | 同じモデル・head・精度・総スレッド・Rayon配分なら重みを再利用。ジョブごとに座標・電荷・スピンと結果キャッシュを更新。モデル／CPU配分切替・中止・失敗・終了時に解放。既存キュー・履歴再開を使用。 |

モデル全ファイルのSHA256、登録ID、head、精度、スレッド数、llmlipの版、CPU/direct/β表示を結果へ保存します。履歴再開時はモデル同一性を確認し、条件の違う計算結果を混ぜません。重みのパス・接続Tokenは保存結果に含めません。学習済み重みや計算対象の座標をブラウザから外部へ送信する処理もありません。

### 検証

アプリのリポジトリルートから実行します。`LLMLIP_TEST_MODEL`にはH/Oを含むfloat64モデルを指定してください。既定試験では、学習済み重みを暗黙に取得しません。

```bash
node --test molecule-visualizer/tests/*.test.cjs
python -m unittest discover -s molecule-visualizer/tests -p 'test_*.py' -v
LLMLIP_TEST_MODEL=/absolute/path/model.e3rs \
  python -m unittest discover -s molecule-visualizer/tests -p test_llmlip.py -v
LLMLIP_TEST_MODEL=/absolute/path/model.e3rs \
  node molecule-visualizer/tests/llmlip-browser.cjs
```

最後の試験にはNode.jsのPlaywrightとChromiumが必要です。実行結果・未実施の範囲は[AFIR-VALIDATION.md](../AFIR-VALIDATION.md)へ記録します。上流の[検証範囲](https://github.com/mizukami-group/llmlip.rs/blob/6bfb0418cc5aba0a13416fd783994fa82552cc34/docs/VALIDATION.md)と本接続の試験を区別してください。

## UMA（fairchem-core）の導入と設定

サービス起動時の `--uma-task` がジョブの既定値になります。接続後は、使用するモデルが対応するタスクを計算画面で選べます。既定の `omol` は非周期分子用で、電荷とスピン多重度を指定できます。バルク用には3方向周期、表面用には面内2方向周期または真空付きの3方向周期のセルを指定します。タスク名は接続画面と結果JSONに記録します。ジョブの原子数上限は500で、振動・経路などの手法には個別の上限があります。

| タスク | 対象と入力 | セル・応力 |
|---|---|---|
| `omol` | 孤立分子。MIN、AFIR、経路緩和、分子のTS・振動・IRC、固定セルMD | 非周期 |
| `omat` | 無機材料。元素と周期構造を入力 | 固定セル、セルMIN、圧力記録、等方NPT |
| `omc` | 分子結晶。分子結晶用のエネルギー基準 | 固定セル、セルMIN、圧力記録、等方NPT |
| `odac` | 多孔性材料によるガス吸着（ODACの学習範囲） | 3方向周期、固定セル |
| `oc20`、`oc22`、`oc25` | 各データセットの触媒表面・吸着系。酸化物表面には対応するモデルでOC22を選択可能 | 2または3方向周期、固定セル。圧力記録・NPTの対象外 |

材料タスクの画面では電荷0・多重度1を入力します。この2値は未指定を表し、計算器に電荷やスピンを渡しません。AnySolvはomol専用です。OC20には酸化物や陽に配置した溶媒は含まれません。[タスクの適用範囲](https://facebookresearch.github.io/fairchem/uma/)・[上流で検査する物理量](https://facebookresearch.github.io/fairchem/regression-suite/)・[今回の実測範囲](../docs/audit-20261201/materials.md)

1. [facebook/UMA](https://huggingface.co/facebook/UMA)で利用条件を確認し、モデルへのアクセス承認を取得します。
2. Linux / WSL2のPython 3.12専用環境で、次を実行します（Windowsネイティブでの動作確認は未実施）。

```bash
python3.12 -m venv .venv-uma
source .venv-uma/bin/activate
python -m pip install --upgrade pip
python -m pip install "fairchem-core>=2.23,<3" "psutil>=5.9,<8" huggingface_hub
hf auth login
python bridge.py --engine uma --uma-model uma-s-1p2p1 --uma-device cpu --uma-precision float64 --allow-origin https://h-nabata.github.io
```

3. 起動時のURLとbridgeのTokenをページへ入力し「接続を確認」を押します。モデル・タスク・デバイス・精度の表示を確認します。分子なら電荷と多重度を指定します。結晶を扱う例は、上の起動コマンドに `--uma-task omat` を加えます。**Hugging Faceのトークンは端末の認証専用**です。ページの接続Token欄へ貼り付けないでください。

| 起動引数 | 設定 |
|---|---|
| `--uma-model` | `uma-s-1p2p1`（既定）、`uma-s-1p2`、`uma-s-1p1`、`uma-m-1p1` |
| `--uma-task` | 既定は `omol`。ほかに `omat`、`omc`、`odac`、`oc20` を選べます。`uma-s-1p2` と `uma-s-1p2p1` は `oc22`、`oc25` にも対応します。接続後の選択はそのジョブに適用します。 |
| `--uma-checkpoint` | 入手済みの公式UMAチェックポイント（.pt）のローカルパス。単一の非周期原子の参照エネルギーを使う場合は、参照表も取得する通常のモデル名を使用してください。対応するモデル名を `--uma-model` で指定します。ブリッジ起動時の指定だけを受理し、結果には重みのSHA-256を記録します。 |
| `--uma-device` | `cpu`（既定）/ `cuda:0` / `cuda:1` 等（`cuda` は `cuda:0`）。画面からも選択できます。CUDAは対応GPU・ドライバー・PyTorchが必要。使用不可なら起動時にエラーとし、CPUへ黙って切り替えません。 |
| `--uma-precision` | `float64`（既定）/ `float32`。TS・微小変位の振動解析ではfloat64を推奨。float32はメモリ・計算時間を抑える選択肢。 |
| `--threads` | CPUスレッド数（既定1）。PyTorchにも設定します。 |
| `--job-timeout` | モデル読み込みを含む1ジョブの上限秒数。既定1800。初回取得が長い場合は例：`--job-timeout 7200`。 |

UMAには`--method`（GFN法）や`--binary`（g-xTB実行ファイル）を指定できません。SCF反復・電子温度・暗黙溶媒の設定も流用しません。`--evaluation-timeout`はg-xTB専用で、UMAはジョブ全体の時間上限と中止処理を使います。Sellaは必要な場合に同じ環境へ `python -m pip install "sella>=2.6,<3"` で追加します。

計算実行時にモデルを読み込みます。「接続を確認」の成功はモデル取得・推論の成功を意味しません。UMA／AnySolvは同じモデル・タスク・デバイス・精度のジョブ間で常駐し、一括MINでも再利用します。分子の元素、電荷、多重度、溶媒、ASEの状態はジョブごとに更新します。モデル条件が変わった場合、中止・失敗時、サービス終了時にはプロセスを終了します。「計算履歴 / キュー」の解放ボタン、または `--no-resident-models` でもメモリを解放できます。通常 `~/.cache/fairchem` に重みのキャッシュが残り、認証情報はHugging Faceのローカル設定に保存されます。計算座標や結果はHugging Faceへ送信しません。各評価の一時ファイルはジョブ終了時に削除し、計算履歴は後述の保存先へ残します。

選択したタスク名を`FAIRChemCalculator`の`task_name`へ渡します。omolでは、`atoms.info['charge']`へ全電荷、`atoms.info['spin']`へ**2S+1の多重度**を渡します。g-xTBの`--uhf`の値（2S）とは異なります。ASEの出力は既にeV・eV/ÅなのでHartree/Bohr変換を行いません。conservative UMAモデルのみを選択肢とし、`InferenceSettings(tf32=False, compile=False, merge_mole=False, execution_mode='general', base_precision_dtype=...)`を明示します。ジョブ種別によって精度を自動変更せず、MINからCI-NEB・TS・振動解析まで同じ設定を使用します。

結果JSONにはモデル名・task・device・精度・推論設定・fairchem-core/PyTorchの版を記録します。UMAは学習済みポテンシャルの予測で、DFTのSCFを実行するわけではありません。モデルやタスクが異なるエネルギー、tblite/g-xTBの絶対エネルギーとは直接比較しないでください。未知の構造や反応に対する精度・TSの妥当性は別途検証が必要です。

接続エラー時は利用承認、同じ環境での`hf auth login`、PyTorchの導入、モデルキャッシュを確認してください。上流のHTTP例外に含まれる認証情報やURLはページへ返しません。メモリ不足は中止として扱い、構造が得られていれば既存の途中結果保存を使います。

実装参照：[公式導入手順](https://facebookresearch.github.io/fairchem/install/)、[omolの電荷・多重度](https://facebookresearch.github.io/fairchem/quickstart/)、[推論設定・精度](https://facebookresearch.github.io/fairchem/ase-calculator/)、[モデル一覧](https://huggingface.co/facebook/UMA)。材料タスクの出力仕様はfairchem-core 2.26.0で照合しました。検証範囲は[AFIR-VALIDATION.md](../AFIR-VALIDATION.md)を参照してください。

入手済みの重みを用いた周期系の試験はリポジトリのルートから実行できます。ブラウザ試験にはPlaywrightとChromiumも必要です。

```bash
python molecule-visualizer/tests/benchmark_uma_periodic.py --checkpoint /path/to/uma-s-1p2p1.pt
PYTHON="$(which python)" UMA_TEST_CHECKPOINT=/path/to/uma-s-1p2p1.pt node molecule-visualizer/tests/uma-periodic-browser.cjs
```

## AnySolvの溶媒補正をUMAに追加する

UMA用環境へ `python -m pip install "anysolv[ase,hub]==0.1.0"` で追加し、保存したbridge.pyで起動します。

```bash
python bridge.py --engine uma --uma-device cuda:0 --anysolv --anysolv-device cuda:1 --allow-origin https://h-nabata.github.io
```

2枚のGPUがある場合の例です。CPUを使う場合は両方のデバイス指定を `cpu` にします。接続後、「AnySolvで溶媒補正する」をオンにし、溶媒・モデル・各モデルの実行デバイスを選びます。補正は既定オフ。設定はMIN、一括MIN、AFIR、CI-NEB、TS、振動解析で共通です。AFIR欄にも選択中の溶媒を表示します。

- **Compact**（`model_compact`）：軽量モデル。パッケージ同梱で、最初の選択です。
- **MoE**（`model_moe`）：大規模モデル。配布元 [antonknee/anysolv](https://huggingface.co/antonknee/anysolv) の利用条件を確認し、必要な承認を取得してください。bridgeは承認操作や暗黙のモデル変更を行いません。

```bash
hf auth login
hf download antonknee/anysolv model_moe.pt --local-dir ./anysolv-weights
python bridge.py --engine uma --uma-device cuda:0 --anysolv --anysolv-model model_moe --anysolv-checkpoint /absolute/path/to/anysolv-weights/model_moe.pt --anysolv-device cuda:1 --allow-origin https://h-nabata.github.io
```

`--anysolv-checkpoint` は指定モデルのローカル絶対パスです。ブラウザから任意のファイルパスは受け付けません。導入済みのモデルだけが選択肢に出ます。溶媒はインストール済みAnySolvの公式溶媒表から選択し、入力ミスを気相として扱いません。対応する溶媒すべてが同等の学習・検証範囲という意味ではありません。

UMAはジョブプロセス、AnySolvは独立した常駐子プロセスで読み込みます。各プロセスでPyTorchの読み込み前に `CUDA_VISIBLE_DEVICES` を設定し、内部では1枚のGPUとして使います。画面の `cuda:N` はbridge起動時に見えているGPUの番号です。起動環境ですでにマスクしている場合は、その番号・UUID対応を維持します。同じGPUも選べますが2モデル分のVRAMが必要です。AnySolvの評価を先に送信し、その間にUMAを評価します。CPU配列に戻したエネルギーと力を加算するので、GPUをまたぐ自動微分は不要です。

物理ポテンシャルは `Ephysical = EUMA + ΔEsolv`、力は `Fphysical = FUMA + ΔFsolv`（`F = −∇E`）。座標・原子順・総電荷・スピン多重度を両モデルで共有します。AFIRはこの物理ポテンシャルに人工項を別途加えます。AnySolv補正だけをNEBの力から省くことはありません。ASEの拘束は加算後の力へ適用されます。

両モデルの精度は `--uma-precision`（既定float64）で統一。AnySolvはreference `default`（general、TF32・compile・MoE merge無効）を使い、TSや有限差分解析でも同じ設定を維持します。これはSMD由来の学習された溶媒補正であり、温度・エントロピー・標準状態補正をすべて含む反応自由エネルギーではありません。溶媒やモデルを変えたエネルギーは区別して扱ってください。

JSONの `energies` は溶媒補正込みです。`energyComponents.uma` と `energyComponents.solvation` に同じフレームの内訳を保存し、MIN/TS履歴にも付けます。結果表のエネルギーにカーソルを置くと内訳を確認できます。`provenance` は溶媒・モデル・選択GPU・精度・AnySolv版・モデルSHA256を含みます。認証情報・モデルのパスは結果へ出しません。補正モデルの失敗時は停止し、完成済みの評価だけを途中結果として残します。中止・タイムアウト時は両モデルのプロセスを終了します。AnySolvの重みはパッケージ内または指定したダウンロード先に残り、各ジョブの中間データは一時フォルダーとともに削除します。

参照：[AnySolv公式コード・導入例](https://github.com/Ant-on-knee/anysolv)、[エネルギー・力API](https://github.com/Ant-on-knee/anysolv/blob/main/predict.py)。実GPU2枚での検証範囲は [AFIR-VALIDATION.md](../AFIR-VALIDATION.md) に記載します。

## 1. tblite / g-xTBの導入

Python 3.10以上を使用します。[bridge.py](./bridge.py) を保存してください。以下の手順はbridge.pyだけをダウンロードした場合にも使えます。[requirements.txt](./requirements.txt) は基本パッケージ（numpy・ase・psutil）の一覧で、tbliteは含みません。

### 計算エンジンを選ぶ

使いたい計算エンジンを選んで導入します。UMAは後述の専用環境を使用してください。

| 起動時の指定 | 計算手法 | 必要なもの | このアプリで扱える系 |
|---|---|---|---|
| `--engine tblite` | GFN2-xTB（既定）、GFN1-xTB、IPEA1-xTB | tbliteのPython API（condaでは`tblite-python`） | 非周期系・3方向周期系 |
| `--engine gxtb --binary …` | g-xTB | 公式のg-xTB対応xtb実行ファイルと付属ライブラリ | 非周期系 |
| `--engine uma --uma-task …` | 学習済みUMA | fairchem-core、PyTorch、利用承認済みUMAモデル | タスクにより非周期分子、3方向周期の材料、2または3方向周期の表面 |
| `--engine rdkit` | MMFF94、MMFF94s、UFF | RDKit、妥当な結合次数と形式電荷を持つ明示的な分子 | 非周期分子の単点、固定セルMIN、NVE・NVT |
| `--engine llmlip --llmlip-model …` | 登録した学習済みポテンシャル | llmlip Python拡張と変換済み重み | 元素、境界条件、応力等はモデル・headに依存 |

**通常配布版tblite 0.7.0はg-xTBに対応していません（2026年10月15日確認）。** [tbliteの組み込み手法](https://tblite.readthedocs.io/en/latest/spec/methods.html)は上表の3種類です。[公式g-xTB](https://github.com/grimme-lab/g-xtb)は改変版tbliteを内部で使用していますが、通常配布版tbliteのPython APIとは異なります。g-xTBが目的なら、下の「g-xTBの実行ファイルを使う」へ進んでください。

### Windowsでtbliteを使う（推奨：Miniforge）

1. [Miniforge公式配布ページ](https://conda-forge.org/download/)からWindows x86_64版をインストールします。
2. スタートメニューの「Miniforge Prompt」を開き、専用環境を作ります。既存のPythonや仮想環境を削除する必要はありません。

```bat
conda create -n molecule-studio -c conda-forge --override-channels python=3.12 numpy ase psutil "tblite-python>=0.4,<1"
conda activate molecule-studio
python -c "import numpy, ase, psutil; from tblite.interface import Calculator; print('OK')"
```

3. `OK`が表示されたら、bridge.pyの保存先へ移動して起動します。次のパスは実際の保存先に置き換えてください。

```bat
cd /d "C:\Users\ユーザー名\Downloads"
python bridge.py --engine tblite --allow-origin https://h-nabata.github.io
```

次回以降もMiniforge Promptで `conda activate molecule-studio` を実行し、保存先へ移動してから起動します。conda-forgeでのPython APIのパッケージ名は **`tblite-python`** です。`tblite`だけの導入ではPython APIを導入したことにはなりません。[tblite公式Pythonチュートリアル](https://tblite.readthedocs.io/en/latest/tutorial/python/singlepoint.html)もこのパッケージを使用しています。

#### pipで「Unknown compiler(s)」が出た場合

Windows用の対応wheelが見つからないと、pipは `tblite-….tar.gz` を取得してソースからビルドします。`Unknown compiler(s): … ifort … ifx … gfortran …` は、そのビルドに必要なFortranコンパイラが見つからないというエラーです。Visual StudioのC/C++コンパイラだけでは足りません。利用者のコマンド入力の誤りではなく、以前の案内がWindowsでのバイナリ配布条件を説明していませんでした。

通常の導入ではコンパイラを追加する必要はありません。上記のMiniforge環境を新しく作ってください。`pip install tblite`を繰り返したり、`--only-binary`を外してソースビルドを始めたりする必要はありません。自前ビルドを行う場合は[公式のビルド要件](https://tblite.readthedocs.io/en/latest/installation.html)を確認してください。

### WSL / Linux / macOSでtbliteを使う

```sh
python3 -m venv .venv
source .venv/bin/activate
python -m pip install "numpy>=1.24,<3" "ase>=3.25,<4" "psutil>=5.9,<8"
python -m pip install --only-binary=:all: 'tblite>=0.4,<1'
python -c "import numpy, ase, psutil; from tblite.interface import Calculator; print('OK')"
python bridge.py --engine tblite --allow-origin https://h-nabata.github.io
```

`--only-binary=:all:` は対応wheelがない場合にソースビルドへ進むことを防ぎます。「No matching distribution found」なら、そのOS・CPU・Pythonに対応するwheelを取得できていません。その場合はMiniforgeを導入して、Windowsの例と同じ `conda create` と `conda activate` を使えます（フォルダー移動には通常の `cd` を使用）。Windows＋WSLで既存の計算エンジンを利用する場合は、サービスもそのWSL内で起動します。

### g-xTBの実行ファイルを使う

このアダプタは、[公式g-xTBリポジトリ](https://github.com/grimme-lab/g-xtb) が配布する **`xtb --gxtb --grad` 対応版**を対象にしています。旧版の独立した `gxtb` 実行ファイルとはコマンド形式が異なります。実行ファイルと付属ライブラリはユーザーがローカルに導入します。g-xTB使用時はtbliteのPythonパッケージは不要です。

[公式のbinariesフォルダー](https://github.com/grimme-lab/g-xtb/tree/main/binaries)からOSに対応する配布物を取得し、展開してください。通常版のxtbではなく、g-xTB対応版を指定します。

#### Windows（コマンドプロンプト）

Python 3.10以上を用意し、bridge.pyの保存先で専用環境を作ります。以下の2種類のパスを実際の保存先に置き換えてください。付属DLLも配布時の配置を保ち、xtb.exeがあるbinフォルダーをPATHへ追加します。

```bat
cd /d "C:\Users\ユーザー名\Downloads"
python -m venv .venv-gxtb
.venv-gxtb\Scripts\python.exe -m pip install "numpy>=1.24,<3" "ase>=3.25,<4" "psutil>=5.9,<8"
set "PATH=C:\path\to\g-xtb\bin;%PATH%"
"C:\path\to\g-xtb\bin\xtb.exe" --help
.venv-gxtb\Scripts\python.exe bridge.py --engine gxtb --binary "C:\path\to\g-xtb\bin\xtb.exe" --allow-origin https://h-nabata.github.io
```

`--help`で起動でき、`--gxtb`と`--grad`が使える版であることを確認します。`set`は現在のコマンドプロンプトだけに適用されます。次回も保存先へ移動し、PATHを設定してから最後の起動コマンドを実行してください。仮想環境の作成とpipによる導入は初回だけです。

#### WSL / Linux / macOS

```sh
python3 -m venv .venv-gxtb
source .venv-gxtb/bin/activate
python -m pip install "numpy>=1.24,<3" "ase>=3.25,<4" "psutil>=5.9,<8"
/absolute/path/to/xtb --help
python bridge.py --engine gxtb --binary /absolute/path/to/xtb --allow-origin https://h-nabata.github.io
```

`/absolute/path/to/xtb`は対応実行ファイルの絶対パスに置き換えます。macOSでは付属ライブラリも配置し、公式READMEの案内に従ってください。WSLではLinux用バイナリとWSL内のPythonを使います。

既にtblite用のPython環境を作った場合は、その環境を再利用し、g-xTB対応実行ファイルを指定して起動することもできます。g-xTB使用時はtbliteのPythonパッケージを呼び出しません。空白のあるパスは引用符で囲みます。サービスは引数配列と `shell=False` で実行し、ブラウザからコマンド・任意の引数・ファイルパスは受け取りません。

### 起動後の接続（両エンジン共通）

起動するとURLと、起動のたびに変わる `Token` が表示されます。アプリの接続先URLと接続トークン欄へ入力し、「接続を確認」を押してください。ブラウザからローカルネットワークへの接続許可が求められた場合は許可します。接続トークンはブラウザの永続ストレージ・プロジェクト・結果JSONに保存しません。

端末はアプリの利用中開いたままにします。エンジンを切り替える場合はCtrl+Cでサービスを停止し、もう一方の `--engine` で起動して、新しく表示されたTokenで接続し直してください。

### 公開サイトから接続できない場合

ブラウザ・組織のポリシーによってHTTPSサイトからlocalhostへの接続が制限される場合があります。ブラウザ全体のセキュリティ設定を無効化する必要はありません。リポジトリを手元に取得して、アプリも同じローカルサービスから配信できます。

```bash
python bridge.py --engine tblite --site-dir /path/to/h-nabata.github.io/molecule-visualizer
```

`http://127.0.0.1:8766/` を開き、端末に表示されたTokenで接続します。この場合、公開サイト用の `--allow-origin` は不要です。`--site-dir` には必ずアプリのフォルダーを指定してください。

### Gaussianのバイナリチェックポイントを開く

Gaussianを導入したPCでは、通常の起動コマンドに `--formchk-binary` を追加できます。Gaussianの環境設定を読み込んだ端末で、インストール済みの `formchk` 実行ファイルを絶対パスで指定します。たとえばtbliteと同じブリッジで使う場合は、次のように起動します。

```bash
python bridge.py --formchk-binary /path/to/g16/formchk --allow-origin https://h-nabata.github.io
```

ローカルエンジンに接続した状態で `.chk` を開くと、ブリッジが一時フォルダーでFCHKへ変換します。入力と変換結果はそれぞれ50 MiBまでで、転送と変換にはそれぞれ30秒の上限があります。変換の入力・出力はジョブ履歴に残りません。端末側で `formchk input.chk output.fchk` を実行済みの場合は、FCHKをブラウザで開けます。[Gaussian formchk](https://gaussian.com/formchk/)

### ReShikiで2D描画を変換する

[ReShiki](https://reshiki.com/guide/install/)をインストールし、`reshiki --cli info`が動作することを確認します。連携はReShiki 0.17.1で検証しました。ブリッジを起動するときは、使用する実行ファイルの絶対パスを追加します。

```bash
python bridge.py --reshiki-binary "/absolute/path/to/reshiki" --allow-origin https://h-nabata.github.io
```

計算の接続設定でローカルブリッジに接続した後、「2D描画 / SMILES」でReShikiを選びます。2DのMOLからSVG・PNG・PDF・CDXMLを作成し、CDXMLからはMOLとして分子の結合と2D座標を取り込みます。反応矢印、注釈、原子マッピングなど、図や計算で使う属性の保持範囲は変換形式に依存します。元の作図ファイルと3Dプロジェクトを保管してください。[ReShikiの変換コマンド](https://reshiki.com/developer/agent-cli/#convert)

実行ファイルは利用者が導入します。変換データは手元のブリッジへ渡し、一時フォルダーに保存して処理後に削除します。変換は一度に1件で、入力はUTF-8で4 MiB、出力は16 MiB、変換時間は30秒までです。

## 2. 操作

1. 構造を読み込み、座標欄の未適用編集を適用します。経路の場合は「反応経路の初期構造」から3〜20構造を生成するか、複数構造XYZ/SDFなどを読み込みます。
2. 「外部エンジン / 経路緩和」で接続し、**系全体の電荷とスピン多重度**を確認します。多重度は `2S+1`、エンジンへ渡す不対電子数は多重度−1です。g-xTBの閉殻一重項では `--uhf` を付けません。
3. 操作、収束閾値、最大ステップ数などを設定して計算します。経路の元素・原子数・File-order・セルは全フレームで同じである必要があります。
4. エネルギー図、数値表、収束状態を確認して「結果を構造へ適用」を押します。適用前の描画構造は変わりません。計算開始後に構造・編集欄が変更された場合は上書きを拒否します。適用は1回のUndoで戻せます。
5. 「エネルギー・力・履歴をJSON保存」で入力条件、座標、各原子の力、全エネルギー、ステップ履歴を保存できます。適用した構造列は既存の全フレームXYZ/SDF/プロジェクト保存も利用できます。

一度に実行するジョブは1つ、最大500原子・100構造です（bridge.py 1.4.0）。電荷・スピンの偶奇、非有限座標、周期最小像で0.1 Å未満の重なりを検査します。電子計算のSCF失敗はエラーとして停止し、未検証の構造を自動適用しません。最大ステップ到達は「未収束」と表示します。

bridge.py 1.1.2以降では、外部エンジンの最大ステップ数を1〜10,000で指定できます（ブラウザの既定値はCI-NEBが100、通常最適化・TSが150）。1.1.1以前の上限は1,000です。AFIRの既定値・上限は10,000です。旧サービスの場合はファイルを差し替えて再起動し、新しいTokenで再接続してください。

収束しきい値と最大変位の上下ボタンは0.01刻み、ばね定数は0.1刻みです。0.00001などの細かな値は直接入力できます。計算に使える下限は収束しきい値0.00001、最大変位・ばね定数0.001で、0は拒否します。

「計算を中止」でネイティブ計算も停止します。接続を失ったりブラウザを閉じたりした場合、計算はローカル側で継続することがあります。端末の **Ctrl+C** でサービスと計算を停止できます。既定のジョブ上限は30分、g-xTBの1評価上限は120秒、計算スレッド数は1です。必要ならサービス起動時に `--job-timeout 3600 --evaluation-timeout 300 --threads 4` などを指定します。終了した計算は次の計算で置き換わるため、必要な結果は保存してください。

## 3. 緩和方式

座標単位はÅ、エネルギーはeV、力はeV/Åです。tbliteとg-xTBの原子単位を変換し、`F = −∇E` とします。質量重み付けなしの、**全原子をまとめた3N次元Cartesian空間**で接線を定義します。個々の原子で独立に射影する方式ではありません。

局所単位接線を `τᵢ` とすると、物理的な力の直交成分は次の通りです。

```text
F⊥ᵢ = Fᵢ − (Fᵢ · τᵢ) τᵢ
```

| 操作 | 内部構造への力 | 端点 |
|---|---|---|
| 評価 | 移動なし。物理的な力・エネルギーを取得 | 移動なし |
| 単一構造の最適化 | 全物理力 | 現在の1構造のみ |
| 直交方向のみ緩和 | `F⊥`。接線方向のばね・再配置なし | 固定 |
| 通常NEB | 通常像は直交する物理力と接線方向のばね力 | 固定 |
| CI-NEB（既定の経路モード） | 通常像はNEB。CI像は `F − 2(F·τ)τ`、ばねなし | 物理力で最適化（画面の既定）／固定 |
| LUP系（CI-String） | 通常像は `F⊥`、CI像は `F − 2(F·τ)τ`。全像ばねなし、弧長再分布あり | 物理力で最適化（画面の既定）／固定 |

AFIRの抽出列の取り込み、3構造以上の経路を開いた際の初期選択ではCI-NEBを選択します。通常NEBは「計算手法を選ぶ」からも実行できます。CI-NEBではCI開始ステップ（初期値5）までは通常NEBで経路を緩和し、指定ステップ以降に最高エネルギーの内部ノード1つをCI像にします。CI開始ステップは最大ステップ数より小さく設定してください。bridge.py 1.18.0以降では、CI-NEBとLUP系の両端を経路の内部ノードと同じ反復中に、それぞれの物理力で最適化できます。端点にはばね力を加えず、接線方向の力も取り除きません。APIでは `endpointMode` に `relax` または `fixed` を指定します。以前の保存条件やAPI入力でこの項目を省略した場合は固定です。

bridge.py 1.20.0以降では、「数値条件・アルゴリズム」で経路全体のL-BFGSを選択できます。NEB・CI-NEB・CI-Stringで利用でき、上限内で変位を調整します。g-xTBの試行構造でSCFが未収束の場合は刻み幅を縮小して再計算します。[自由度を保った経路の最適化](../AFIR.md#自由度を保った経路の最適化1200)

bridge.py 1.19.0以降では、非周期分子のNEB・CI-NEB・CI-Stringで鏡映対称性を保てます。使用する場合は最新版のbridge.pyへ差し替えてサービスを再起動し、計算設定の「入力経路の鏡映対称性を保つ」で対応する原子対を指定します。大きく非対称な構造列を意図して対称化する場合は、原子対応を確認して初期補正の上限を指定します（既定0.05 Å）。端点の固定／緩和は個別に選べます（通常NEBは固定）。エネルギーと力が小さな変位に対して大きく食い違った場合は結果に警告が出ます。[鏡映拘束と収束判定](../AFIR.md#鏡映対称性を保った経路緩和1190)・[ブタジエンでの検証例](../BUTADIENE-BENCHMARK.md)

LUP系（CI-String）は接線垂直緩和に弧長再分布と遅延CIを加えた独立実装です。GRRMのLUPと同一ではなく、GRRMによる端点・各極大点の独立最適化を行うものでもありません。ばね定数は使用しません。FIRE／投影L-BFGS、自動ノード追加、経路分割、結果のTS最適化・保存に対応します。使い方・既定値は[計算・解析の案内](../RESEARCH.md#lup系ci-string)、数式と失敗時の扱いは[数値仕様](../AFIR.md#lup系ci-stringの数値仕様)を参照してください。

操作メニューの「単一構造の最適化（AFIR法を含む）」では、「通常の単一構造最適化（人工力なし）」または「AFIR法の設定を開く」を選べます。AFIRを選ぶと専用パネルへ移り、原子団ペア・人工力・探索条件を確認して「AFIR探索を開始」で実行します。通常の最適化に登録済みの人工力が自動で加わることはありません。

接線には隣接構造のエネルギー差を重みにしたimproved tangentを使用します。エネルギーが同じ場合は幾何学的な接線にフォールバックします。CIは指定ステップ以降の最高エネルギーの内部構造1つです。**CI像は意図的に接線方向へ登るので、「直交方向のみ」ではありません。** 最高点の候補が変わると積分器の速度をリセットします。

NEB・直交緩和と既定の単一構造最適化の座標更新は変位上限付きFIRE方式です。直交モードでは力の射影に加え、蓄積した速度と実際の更新量を毎ステップの接線へ再射影します。変位上限は各構造の全3N成分に共通の係数で適用します。原子ごとに異なる係数で切り詰めると直交性が壊れるため、その方式は使いません。報告される接線方向最大更新は `max |ΔRᵢ·τᵢ|` です。

「接線方向に動かない」は**各ステップの局所接線に対して**成立します。経路の曲率・接線自体は緩和で変化するため、最初の経路上の弧長や端点間の直線への射影位置を厳密に固定する制約ではありません。直交力が収束しても、接線方向の物理力が残ることがあります。構造が不適切に全方向へ最小化されることは防ぎますが、得られた経路・最高点が真の最小エネルギー経路・一次鞍点であることまでは保証しません。固定端点を使う場合は両端を事前に最適化してください。TS候補の確認には振動解析と両方向のIRCを使います。

ブラウザ内の**初期経路の衝突緩和**も変更しました。距離補間の人工的な目的関数の勾配、弱い平滑化項、初期の対称性を崩す摂動を、幾何学的な局所接線に直交する方向へ射影します。端点を固定し、隣接構造を同じ反復時点で評価します。こちらは電子エネルギーを計算せず、NEBのばねやCI像も使用しません。

## 4. 周期系・対応範囲

- **tblite:** 非周期と3方向周期に対応します。部分周期の指定は、物理計算で周期の向きが増えてしまうため受理しません。格子・座標をBohrへ変換します。GFN2-xTB（既定）、GFN1-xTB、IPEA1-xTBは `--method` で選択できます。元素は最大Rn（Z=86）、実際のパラメータ対応はエンジンが判定します。
- **g-xTB:** このアダプタは非周期系専用です。周期セルが有効な入力は拒否します。元素の上限はLr（Z=103）。`xtb --gxtb --grad` のTurbomole形式gradientからエネルギー・勾配を読み、元素順序と返された座標も照合します。
- 固定セルの経路は連続したCartesian座標で緩和します。セル内へ折り返されたXYZ列は、既定では直前のフレームに最も近い周期像へつなぎ直します。意図した移動が半セルを超えるときはこの設定を解除し、連続座標を入力します。CI-NEB・CI-Stringでは端点を独立に緩和するか固定するかを指定できます。
- 原子を矩形で固定すると基板の該当原子は経路上も動きません。POSCARのSelective dynamicsと、各手法が受理する拘束の種類は[周期構造の計算手順](../PERIODIC.md)を参照してください。経路の全構造には同じセル、周期方向、元素順序を使います。可変セルNEBは対象外です。
- CIFの部分占有は計算前に確定した構造へ整理します。SMILES/MOLの結合次数は電子計算へ強制せず、元素・座標・総電荷・多重度を渡します。同位体は通常のBorn–Oppenheimerエネルギーに影響しません。振動解析はASEの標準原子質量を使います。現在の画面ではMOLの同位体指定・XYZの個別質量を持つ構造の振動解析を拒否します。

## 5. 接続の境界

サービスは **127.0.0.1のみ**に待ち受けます。毎回のランダムBearerトークン、Hostヘッダーの限定、許可Originとの完全一致、JSON POST、入力サイズ・数値・ジョブ数の制限を併用します。CORSだけを認証として使用しません。`--allow-origin` は信頼するサイトだけに指定してください。

サービスの接続権限は、その許可したサイトのJavaScriptを信頼することを意味します。トークンの漏洩や許可サイトの侵害まで防ぐサンドボックスではありません。管理者権限で起動する必要はありません。計算の各評価は一時フォルダーで実行し、中止・失敗・完了後に削除します。任意のシェルコマンドやユーザーのファイルを読み書きするAPIは提供しません。

## 6. 検証と参考仕様

```bash
python -m unittest discover -s molecule-visualizer/tests -p 'test_*.py' -v
node --test molecule-visualizer/tests/*.test.cjs
```

テストはリポジトリのルートで実行します。解析的二重井戸ポテンシャルでの収束、実際の変位の直交性、端点固定、ASEのimproved-tangent NEB/CI力との一致、tblite実計算の有限差分勾配・単一最適化・固定セル経路、HTTP認証・Origin・Host検証、ネイティブ子プロセスの中止を検査します。`GXTB_TEST_BINARY=/absolute/path/to/xtb` を環境変数に設定するとg-xTBの実エネルギー・勾配の有限差分検証も実行します。

g-xTBは公式配布 `xtb-6.7.1-gxtb-140526-linux-x86_64` で検証しています。別バージョンやOSでは導入後に単一構造の評価から確認してください。

- [tblite Python API](https://tblite.readthedocs.io/en/latest/api/python.html)
- [g-xTB公式の実行方法](https://github.com/grimme-lab/g-xtb)
- [xtbのTurbomole gradient出力](https://github.com/grimme-lab/xtb/blob/main/src/io/writer/turbomole.f90)
- Henkelman & Jónsson, *Improved tangent estimate in the nudged elastic band method*, J. Chem. Phys. 113, 9978 (2000), [DOI](https://doi.org/10.1063/1.1323224)
- Henkelman, Uberuaga & Jónsson, *A climbing image nudged elastic band method*, J. Chem. Phys. 113, 9901 (2000), [DOI](https://doi.org/10.1063/1.1329672)

## 7. 複数フラグメントAFIR（1.2.0）

AFIRを利用する場合は、このフォルダーの`bridge.py`を最新版の1.4.0へ更新して再起動します。最大ステップ数の既定値・上限は10,000です。1.1.0のAFIR上限は500ステップで、1.1.1以降は10,000です。追加のPython依存関係はありません。NEBと同じ接続画面を使います。[AFIR操作説明](../AFIR.md)を参照してください。

固定セルの周期AFIRでは、各フラグメント対の原子間距離と方向に最小像を使います。周期系のDS-AFIRは固定した格子座標系で両端を対応させ、選択した生成物像に沿う連続座標を返します。人工項を加えたエネルギーのFIRE最適化を実行し、物理エネルギーと人工項、原子ID付きの評価済みフレームを区別して返します。中止時は受領済みの途中フレームを保持し、子プロセスの終了後に停止を報告します。計算履歴は既定でディスクへ保存し、結果JSONもブラウザから保存できます。

Windowsでの実g-xTB試験と、残る未検証範囲は[追加検証記録](../AFIR-VALIDATION.md)に記載しています。NEBの従来の検証記録とは区別します。

## 8. ライブ表示と結果の対話的な確認（1.2.0）

最新版のbridge.pyをダウンロードして再起動・再接続すると、「計算中のエネルギー・構造を表示」を利用できます。既定ではオンで、AFIRと外部エンジンそれぞれのオン／オフをブラウザに保存します。追加の依存パッケージはありません。

AFIRは探索ステップごとの物理エネルギーと人工項を加えたエネルギーを表示します。NEB・CI-NEB・直交緩和は、最後に全構造の評価がそろった経路のエネルギープロファイルを更新します。ライブ中の構造表示は経路の中央の構造です。単一構造の評価は1点、通常の最適化は計算中に最新の1点を表示します。bridge.py 1.3.0では通常の最適化も終了後に全ステップの構造・エネルギーを表示します。

外部エンジンのライブ表示を開始すると設定ウィンドウを閉じ、構造エリアとグラフを表示します。「計算設定・結果」でウィンドウへ戻り、「計算を中止」で停止できます。通常の結果も「エネルギープロファイルと構造を見る」から点・スライダーを選択してプレビューできます。入力の置き換えは「結果を構造へ適用」で行います。

APIでは /api/info の livePreview: 1 が対応を示します。GET /api/jobs/{id}?preview=1&after={取得済み件数} で任意の進捗表示を取得します。AFIRは1応答最大1,000件のエネルギー差分と最新1構造だけを返します。経路はジョブ入力の livePreview: true を指定した場合に最新の完全な経路を保持します。通常のGETは途中座標を返しません。Host・Origin・Bearer Tokenの検証は従来どおり必要です。分子データを外部サーバーへ送信しません。

## 9. 通常の最適化履歴とXYZ保存（1.3.0）

`bridge.py`を1.3.0へ差し替えて再起動・再接続すると、通常の最適化でも初期構造と全更新後の評価済み座標を保持します。ライブ表示はオフのままで利用できます。追加のエネルギー評価は行いません。`/api/info`の`optimizationTrajectory: 1`が対応を示し、結果の`trajectory.images`と`trajectory.energies`に同じステップの座標・エネルギーを格納します。従来の`images`と`energies`は最終構造1件のままで、「結果を構造へ適用」も従来どおり最終構造を反映します。

中止・失敗時に受領済みの評価済みチェックポイントがある場合は、途中履歴を返します。未評価の座標を補完せず、途中結果は未収束と表示します。通常の進捗応答には履歴を載せず、計算の終了・中止・失敗後にまとめて返します。履歴は最大10,001構造のため、原子数・ステップ数に応じてメモリと最終応答の容量が増えます。

AFIR・通常の最適化・経路計算の結果から「構造列を保存・抽出」を開き、全構造または指定ノード数を1ファイルに保存できます。保存形式は複数フレームXYZとGRRM LUP infile（`# NODE`・`--`で区切る座標列）、抽出方法は番号の等分と累積RMS変位の等分に対応します。NODE形式の保存名は`<名前>_infile.log`です。「全構造を表示」「抽出した構造列を表示」で全文を表示し、ダウンロードせずCtrl+A・Ctrl+Cでコピーできます。NEB・CI-NEBでは終了時の反応経路上のノードを出力します。式・端点・重複・周期系の扱いは[AFIR操作説明の構造列保存](../AFIR.md#構造列の保存とノード抽出)を参照してください。旧bridgeの通常最適化は最終構造だけを保存でき、全履歴が必要な場合は更新後に再計算します。infile出力の追加に伴うbridgeの更新は不要です。


## 10. SellaによるTS最適化・ASE振動解析（1.4.0）

最新版の`bridge.py`に差し替え、起動に使用する**同じPython環境**へSellaを追加します。例えば既存のg-xTB用仮想環境なら、以下のようにそのPythonを明示します。

```bat
.venv-gxtb\Scripts\python.exe -m pip install --only-binary=:all: "sella>=2.6,<3"
```

有効化済みのconda/venvなら`python -m pip install --only-binary=:all: "sella>=2.6,<3"`で構いません。Python 3.12・Sella 2.6で検証しています。対応wheelが見つからない場合はPython 3.12の環境を使用してください。Sella 2.6自体は共通wheelを配布しています。依存する[JAXの公式導入案内](https://docs.jax.dev/en/latest/installation.html#cpu)ではWindows x86_64のCPU用wheelはexperimentalとされ、Visual Studio再頒布可能パッケージが必要になる場合があります。Windowsで導入できない場合は、WSL内でSella・計算エンジン・bridgeをそろえて実行してください。基本requirementsにはSellaを含めていないため、これまでのAFIR/NEBを使うだけなら追加不要です。振動解析だけなら既存のASEを使い、Sellaは不要です。bridgeを再起動して再接続すると、接続状態にSellaのバージョンが表示されます。

1. 描画エリア付近の「現在の構造をTS最適化」を押します。NEB結果からは、表の任意のノードの「TS入力」を押すと、緩和済み経路を描画へ反映し、そのノードを選択した状態でTSの条件が開きます。別の候補はFRAMESで選び直せます。
2. TS手法はSella PRFO（既定）またはRFO。一次鞍点（`order=1`）、Cartesian座標（`internal=False`）を使います。`初期信頼半径`はSellaの`delta0`であり、計算中に調整されるため固定の最大変位ではありません。通常の極小化にはFIRE、ASE L-BFGS、ASE BFGSを選べます。L-BFGSをTS探索として実行することはできません。
3. 電荷・多重度・収束閾値・最大ステップ数を確認して実行します。エネルギーと勾配には接続中のエンジンの物理ポテンシャルを使います。周期対応エンジンでは固定セルでのTS・Γ点振動・IRCと、基板などの原子固定を利用できます。
4. 「最適化後に振動解析」をオンにした場合のみ、得られた最終構造で解析します。既定は**オフ**。最大ステップで未収束でも実行します。「現在の構造の振動解析」なら座標を最適化せずに解析できます。
5. 「振動数表とモードを表示」で、対象モードの振動数（cm⁻¹）と量子エネルギーhν（meV）を表示します。虚振動は`i`を付けて赤字で表示します。表の行をクリックまたはEnter/Spaceで選ぶと、原子の変位矢印が描画されます。必要ならモードをアニメーションできます。表示振幅は最大原子変位（Å）として規格化し、動画の速さは全モード共通です。実時間の振動・虚振動の時間発展ではありません。
6. 「＋/−方向へ変位して入力に適用」で、解析した構造を選択モードに沿って微小変位させられます。変位はUndoできます。モードの符号は任意です。別の構造に編集した後の適用は拒否します。変位後「現在の構造をTS最適化」で再探索できます。これは収束の保証ではありません。

振動解析はASE `Vibrations`の中心差分（2点±δ、または4点±δ・±2δ）。ブラウザの既定δ=0.001 Å。可動原子N個で平衡構造1回と6N/12N回の力評価を行います。最大200原子、ASE標準原子質量を使用します。周期系は固定セルのΓ点を扱い、格子方向に対する回転を自由度として保持します。[周期系の計算法と判定](../RESEARCH.md#irc)。tbliteはTS/振動解析時の`accuracy`を0.01に設定します。g-xTBはローカル実行ファイルのSCF設定を使用します。

モード表・矢印・CSVは全3Nモードを示します。概要には、指定閾値（既定20 cm⁻¹）を超える虚振動の本数を、全モードと並進・回転を除いた内部振動のそれぞれについて表示します。分子が直線なら5個、非直線なら6個の剛体自由度を質量重み付きHessianから射影除去します。単原子の内部振動は0個です。JSONの`vibrations.projected.frequenciesCM`は射影後の振動数を格納し、負号で虚振動を表します。表やCSVの行番号は全3Nモードに対応します。

自動手順は、力が収束した極小候補で内部虚振動0本、一次鞍点候補で1本を要求します。古い結果も全モードを表示できます。射影後の本数を使った自動手順は、ローカルエンジンを更新してから実行してください。小さい虚振動は、初期候補の残留力、力の計算精度、差分幅で変わるため、変位方向と両端の構造を確認します。

非周期・無拘束分子のIRCでは、ASE標準原子質量を使います。Sellaが推定した初期方向から質量重み付きの並進・回転成分を除き、最大原子変位±0.001 Åの2回の力評価で内部方向の負曲率を確認します。正逆両方向には同じ初期モードの逆向きの変位を使います。[アンモニア反転のTS初期候補](../examples/ammonia-inversion-ts-guess.xyz)を読み込み、Sella PRFOで力を0.002 eV/Å以下に収束させ、振動解析と両方向IRCを実行すると、一対の三角錐型構造を確認できます。

非周期分子のモード表には並進・回転を射影除去しない全3Nモードを残し、指定閾値（既定20 cm⁻¹）より大きい虚振動の本数を別記します。熱化学量の計算では別途、質量重み付きHessianから剛体運動を射影除去します。低振動数が不安定な場合は構造の収束、差分幅、2/4点法、電子計算の収束を確認してください。**力の収束、虚振動1本、IRCによる接続確認は別の条件**です。

振動解析中は進捗を表示し、中止できます。差分計算が失敗・中止されても、すでに評価済みの構造結果は保存・適用可能です。未完了の振動数・モードは表示しません。差分キャッシュはジョブ専用の一時フォルダー内にだけ作り、正常終了・中止・失敗時に削除します。モード表のCSVと計算結果JSONを明示的に保存できます。JSONには全モード・条件・Sella/ASEのバージョンを含め、接続トークンは含めません。

- [Sella公式](https://github.com/zadorlab/sella)
- [ASE Vibrations](https://docs.ase-lib.org/ase/vibrations/modes.html)
- [ASE最適化手法](https://docs.ase-lib.org/ase/optimize.html)

## 11. NEB経路へのノード追加（1.4.0）

実行中は「NEBを一時停止してノード追加」を押します。ライブ表示のオン/オフにかかわらず、**全ノードのエネルギーと力が評価済みの最後の経路**を保持します。計算が最初の全ノード評価を終える前に停止した場合は、途中結果はありません。完了後の結果なら「結果の経路にノードを追加」、すでに描画へ反映した経路なら「経路のノードを補間・追加」を使います。

始点・終点の構造番号（画面上の1始まり）と、各隣接ペアに挿入するノード数を指定します。その区間だけをCartesian座標で線形補間し、すべての既存ノード・端点・原子IDを保持します。新しいノードは左側の原子IDを引き継ぎます。自動的な原子対応付け、再整列、周期折り返し、エネルギーの補間はしません。0.1 Å未満の原子衝突は拒否します。複数のTS候補の周辺に、区間を分けて追加できます。合計100ノードまでです。

「補間してNEB再開の設定へ」で新しい経路を適用し、NEB/CI-NEBの条件を開きます。実行を押すまでは計算しません。再開は新しいジョブで、全ノードのエネルギーを再評価し、速度・FIRE履歴・CI開始ステップをリセットします。旧ジョブの内部状態を引き継ぐ厳密なリスタートではありません。CI-NEBの登坂像は従来どおり最高点1つであり、ノードを増やしても複数CIへは変わりません。複数の極大候補は個別のSella TS探索へ渡してください。


## 原子団の重心拘束（v1.11.0）

配布中の `bridge.py` に差し替え、サービスを再起動して新しいTokenで再接続してください。追加依存パッケージはありません。ブラウザの「原子団の重心」で選択原子を登録し、1団の重心位置固定／複数団の相対ベクトル固定／各重心の絶対位置固定を選択できます。MIN・AFIR-MIN・緩和スキャン・一括MINに対応し、原子固定と内部座標拘束を同時に扱います。

`/api/info` の `groupConstraints: true` が対応を示します。入力の `groupConstraints` は `{mode:"relative", groups:[[0,1,2],[3,4,5]], masses:[16,1,1,16,1,1]}` の形式で、全原子の質量をu単位で明示します。結果には参照重心も含み、再開時に保持します。固定セルで使用する場合は、能力情報の `periodicGroupImages: "input-cartesian"` を確認し、重心拘束の `groupConstraints.imageConvention`、または剛体の `rigidGroupImages` に `"input-cartesian"` を指定します。計算中は入力で選んだ周期像の座標を連続的に更新します。原子団内部の形状は自由です。詳細な使い方・質量の扱い・制限は [RESEARCH.md](../RESEARCH.md#原子団の重心を固定した緩和)、射影方法と失敗条件は [AFIR.md](../AFIR.md) を参照してください。

## 高速化版への更新（v1.10.0）

配布ページから新しいbridge.pyを取得し、現在のPythonサービスを終了して、同じ起動引数で再起動してください。ブラウザも再読み込みして接続し直します。既存の計算履歴はそのまま読み込めます。実行中のジョブがある場合は完了後に更新してください。

今回の変更は、完全一致座標の評価再利用、AFIR・衝突検査・接線の重複計算削減、進捗通信と履歴保存の負荷削減です。新たな推論精度の低下や収束条件の緩和はありません。古いbridgeにも接続できますが、完全な改善にはスクリプトの更新が必要です。

結果JSONのperformance.engineCallsは実エンジンの呼び出し回数、exactCacheHitsは完全一致の再利用回数、engineSecondsは実エンジン呼び出しに費やした秒数です。従来のevaluationsは数値アルゴリズムが要求した評価回数として維持します。推論時間と通信・表示時間は分けて比較してください。

### 1.14.0 ModelF / AMF

2つの異なるスピン多重度のエネルギー・力を合成する`modelF`入力を追加しました。例: `{"model":"amf","surface":"lower","alphaKJMol":30,"multiplicities":[1,3]}`。最初の多重度は入力の`multiplicity`と同じにします。`upper`で上側の面を選べます。エンジン・手法・電荷は両状態で共通です。各状態の計算に失敗した場合は停止し、片面だけへフォールバックしません。

カップリングのエネルギー差依存性を含む解析的な力を使用します。通常の最適化・経路計算・AFIR・スキャン・周期セル最適化へ共通の計算器として接続し、保存履歴・再開にも両状態の値を保持します。電子縮退度を指定する熱化学補正との併用は拒否します。UMAのモデル重み・AnySolv常駐プロセスは状態間で共有します。詳細と限界は[ModelF](../MODEL-F)を参照してください。

### 1.13.0 リソース効率の改善

更新した `bridge.py` を保存して再起動・再接続してください。周期衝突検査、拘束投影、再開配列、履歴追記・必要時読み込みが自動的に軽量化されます。旧履歴JSONは引き続き読めます。新しい履歴は `.json`・`.summary`・実行中の `.frames` を同じディレクトリで管理するため、実行中に一部だけ移動しないでください。

CPUの独立評価を並列化する例:

```bash
python bridge.py --engine tblite --threads 8 --workers 4 --allow-origin https://h-nabata.github.io
```

この例では経路ノード・振動変位の4評価を各2スレッド、単一MINは8スレッドで実行します。ワーカー数は既定1、最大8。メモリは同時実行数に応じて増えるので、原子数が多い場合は少ないワーカーから比較してください。UMAは `--workers 1` を使用します。

極小化アルゴリズムに「前処理L-BFGS（疎な結合行列）」を追加。MIN・緩和スキャン・原子／内部座標拘束に対応します。可変セルは既存FIRE／L-BFGSを用い、追加した「原子・セルの変位配分」で√Nのセル計量を選べます。いずれもエネルギー精度・力と応力の閾値を自動で緩めません。
