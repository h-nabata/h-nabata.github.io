# 構造ファイルの読み込み

「ファイルを開く」を押すか、ファイルをページへドラッグ＆ドロップします。COM・INP・IN・LOG・OUTなど複数のソフトで使う拡張子では、ファイルの内容を見て形式を判別します。手元の座標テキストを貼り付ける場合は、「座標データ」の「入力形式・ファイル読み込み」で形式を選べます。

## GRRM .com

ReactantとProductがある入力は、それぞれを1フレームとして読み込みます。Frozen Atomsは全フレームに共通の固定原子として追加します。External Atomsは構造に表示できます。microiterationの設定、Options以降の指令、ReadCommonGeometryによる座標の再追加は読み込みの対象外です。

Gaussianの.comはGRRMの.comと区別し、タイトルを含むCartesian入力とLink1で分けた複数ジョブを読み取ります。ファイルを開いたときに行うのは座標と対応属性の読み込みまでです。

GRRMの.comに `%infile` があっても、表示するのはその.comに書かれた座標です。経路を表示するには、参照先の.logも開きます。

## 対応範囲

座標は読み込み時にÅへ変換します。表には主な拡張子を示します。

| 形式・拡張子 | 読み込む内容・範囲 |
| --- | --- |
| GRRM .com | Cartesian、電荷・多重度、Reactant / Product、External / Frozen Atoms、3本のTV |
| GRRM .log | # Geometry of、# NODE、# ITR.、# STEPで始まるCartesianブロック。EQ/TS一覧・経路。エネルギー・勾配は取り込まない |
| GRRM INP4GEN.rrm | NATOM、NFROZENATOMに基づく構造と固定原子。計算条件は取り込まない |
| Gaussian .gjf / .gau / .com | Cartesian、Link1、電荷・多重度、Units=Bohr/AU、固定フラグ -1、D/T・Iso指定、3本のTV |
| Gaussian .log / .out | 座標だけのログはStandard orientationを優先して構造列を読み込む。単独で開いた振動解析ログからは振動数・変位・記録済みのIR強度、分極率ログからはテンソルと対応する座標系を読み込む |
| ORCA .inp / .in | * xyz、%coords CTyp xyz、$new_job、電荷・多重度、Bohrs指定 |
| ORCA xyzfile | 入力と参照XYZを一緒に選択。同名の参照ファイルを端末内で解決し、XYZを重複フレームとして追加しない。自動ダウンロード・任意パスの参照はしない |
| ORCA .out / .log | CARTESIAN COORDINATES (ANGSTROEM)を優先し、ない場合は(A.U.)。電荷・多重度・収束状態は別途確認 |
| ORCA .hess | 原子座標・振動数・正常振動ベクトル。対応するIR強度表があれば仮想IRスペクトルを表示する |
| XYZ / extXYZ / .txt | 複数フレーム、ヘッダーあり・なし、TV、格子・PBC・追加列 |
| MOL / SDF / SD | V2000 / V3000、複数レコード、結合・同位体・形式電荷・立体指定等 |
| CDXML | 単独で開くと「2D描画 / SMILES」に読み込みます。編集可能なCDXMLと、図としてのSVG・PNGを書き出せます。3D初期座標が必要な場合は、取り込んだ分子を確認してから3D生成を実行します。 |
| CIF | CIF 1.1、複数dataブロック、座標・格子・明示的な対称操作。部分占有は警告 |
| PDB / ENT | MODEL、CRYST1、CONECT。タンパク質はHELIX・SHEETをリボンで表示し、残基ごとに占有率から代替配座を選びます。DNA・RNAは鎖別の塩基配列から残基を選択できます。 |
| PDBx/mmCIF | `_atom_site`の登録Cartesian座標とモデル、`struct_conf`・`struct_sheet_range`の二次構造。結晶情報は記録として保持します。 |
| PDBQT | MODEL、AutoDock原子型と部分電荷。結合は推定。未知の原子型はエラー |
| MOL2 | 複数MOLECULE、明示結合、部分電荷 |
| POSCAR / CONTCAR / .vasp | 明示的な元素名、Direct / Cartesian、格子、Selective dynamics |
| XDATCAR | VASP5、固定ヘッダーの複数configuration。元素名のないVASP4・可変セルは対象外 |
| GROMACS .gro | 固定幅・可変精度の座標、連結フレーム、3/9成分のbox、nm→Å。速度は対象外。元素は原子名から推定するためCA等は要確認 |
| Gaussian .fchk / .fch / .fck | 原子座標、電荷・多重度。単独で開くと、対応する基底関数とMO係数からα・β軌道を描画できます。 |
| Gaussian .chk | 設定済みのローカルブリッジに接続して単独で開きます。Gaussianの`formchk`で変換します。 |
| CUBE / CUB | 原子座標と1列または複数列の体積データの等値面。静電ポテンシャルのデータ列をvdW面やSASの色付けにも利用可能。格子座標は標準のBohrと、負の格子数でÅを指定する形式に対応 |
| Molden / MLD | [GEOMETRIES] XYZを優先して全フレーム。なければ[Atoms] Angs/AU、次いで[FR-COORD] Bohr。軌道・振動変位は対象外 |
| TURBOMOLE coord | $coord（既定Bohr / angs）、原子固定 f。fracや周期セル定義は対象外 |
| Q-Chem .in / .inp | $molecule Cartesian、fragment区切り、@@@、INPUT_BOHR。read・Z-matrixは対象外 |
| NWChem .nw / .inp | geometry…end内の明示Cartesian。angstrom / au / bohr / atomic。対称展開・geometry内の追加指令は対象外 |
| GAMESS .inp | $DATA、C1、原子番号・Cartesian、UNITS=BOHR、ICHARG/MULT。対称展開・原子別基底定義は対象外 |
| DFTB .gen | C / S / F、元素表、格子、分率座標。原点は0 0 0のみ。#コメント対応 |
| SIESTA .fdf | species表、Cartesian（既定Bohr）、Ang / ScaledCartesian / Fractional、LatticeConstant（既定1 Ang）、格子ベクトル・格子定数 |
| SIESTA .XV / .STRUCT_OUT / .STRUCT_IN | XVはBohr座標と格子、STRUCTはÅ格子と分率座標。速度は対象外 |
| Quantum ESPRESSO .in | ibrav=0、明示CELL_PARAMETERS、ATOMIC_POSITIONS、angstrom / bohr / alat / crystal、移動可否フラグ。可変セル出力・ibrav展開は対象外 |
| XCrySDen .xsf / .axsf | ATOMSまたは3次元PRIMVEC / PRIMCOORD、アニメーション。SLAB / POLYMERは対象外 |
| FHI-aims geometry.in | atom / atom_frac、3本のlattice_vector。混在座標・部分周期は対象外。constrain_relaxation等は適用せず警告 |
| プロジェクト .json | 本アプリのプロジェクトを復元。他ファイルと混ぜず単独で開く |
| 振動解析結果 .json | `molecule-vibrations/1`と、その結果を含む`molecule-engine-result.json`を単独で読み込み、分子・周期Γ点モードを表示する |

## 複数ファイル・文字コード・制限

- ファイル選択で渡された順番に構造を連結します。1件でも読み込みに失敗すると現在の構造を維持します。読み込み待ちの間に編集した場合も、その編集を上書きしません。
- 全フレームで原子数と元素順序が一致する場合は、ファイル上の行番号を使って原子IDを揃えます。反応経路として使う前に、同種の原子がフレーム間で入れ替わっていないか確認してください。位置や化学環境からの割当てや、自動重ね合わせはありません。
- 原子数・元素順序が異なる構造も閲覧用の構造列として読み込み、警告します。経路計算には一致した原子対応が必要です。
- 1構造は原則2,000原子までです。PDBとタンパク質のPDBx/mmCIF、およびそれらを保存したプロジェクトは1モデル12,000原子までです。1回のインポートは最大200構造・合計100,000原子、一度に最大200ファイル・合計50 MiBです。XYZ・MOL・CIF・JSON等の既存パーサーには10 MiBのテキスト上限も適用します。[軌道の読み込みと表示の上限](./STRUCTURAL-TOOLS.md#分子軌道体積データを開く)と、計算ごとの上限は別に定めています。
- UTF-8（BOMの有無を問わない）と、BOM付きのUTF-16 LE・BEを読み込めます。UTF-8として不正なテキストはShift_JISとして読み直します。CRLF・LF・CRのいずれの改行も使えます。
- 元素が判別できない行、非有限数や成分の不足がある座標、曖昧な単位はエラーになります。元のファイルを確認し、必要に応じてCartesian座標を含むXYZなどに変換してください。
- Z-matrix入力、ghost/dummy原子、外部include、参照のみで実座標を含まない入力、任意の出力ログ、圧縮ファイル、バイナリ軌跡（DCD、XTC、TRR、ASE TRAJ、HDF5等）、ORCAのGBWは直接読み込みません。必要な座標をXYZやPOSCARなどへ変換してください。
- 読み込んだログの座標は計算の収束やTS検証を保証しません。GRRM・Gaussian・ORCA入力の計算方法や溶媒設定も本アプリの計算条件へ転記しません。
- Frozen Atoms / Gaussian -1 / TURBOMOLE f は本アプリの原子固定へ変換します。POSCARのF F FとQuantum ESPRESSOの0 0 0を原子固定に、一部の軸が固定された原子は方向固定に変換します。POSCARのフラグは分率座標、Quantum ESPRESSOのフラグはCartesian方向です。POSCARへの保存時は、対応する格子方向で表現できないCartesian拘束をエラーで知らせます。固定原子を使える計算モードは既存の制限に従います。
- 分子ビューの「矩形固定」で囲むと、矩形に投影された原子を、奥に重なる原子も含めて固定します。「原子固定」パネルの「矩形で解除」で選択範囲の固定を外せます。
- 編集中の構造をextXYZで保存すると、原子単位の固定およびCartesian方向固定はASE互換の `move_mask` 列、分率方向固定はアプリ独自の `mv_fractional_move` 列に記録します。外部ソフトへ分率方向固定を渡す場合はPOSCARを使用してください。

## 参照仕様

- [GRRM入力](https://afir.sci.hokudai.ac.jp/manual/grrm17/grrm17_12.html)、[構造指定](https://afir.sci.hokudai.ac.jp/manual/grrm17/grrm17_51.html)、[LUP](https://afir.sci.hokudai.ac.jp/manual/grrm17/conventional-calculations/grrm17_15.html)、[INP4GEN](https://afir.sci.hokudai.ac.jp/manual/grrm17/interfaces-with-electronic-structure-calculation-programs/grrm17_48.html)
- [ORCA座標](https://www.faccts.de/docs/orca/6.1/manual/contents/essentialelements/coordinates.html)、[Q-Chem構造](https://manual.q-chem.com/6.1/Ch3.S3.SS2.html)
- [Molden形式](https://www.theochem.ru.nl/molden/molden_format.html)、[DFTB+ GEN実装](https://github.com/dftbplus/dftbplus/blob/main/tools/dptools/src/dptools/gen.py)
- [SIESTA仕様](https://docs.siesta-project.org/projects/siesta/en/5.4/reference/siesta.html)
- Gaussianログ、GRO、TURBOMOLE、XSF等は公開されている[ASEの入出力実装](https://docs.ase-lib.org/ase/io/io.html)も参照。原子順、単位、セルを小さな合成データで検証します。

### PDBの塩基配列から残基を選ぶ

DNAまたはRNAを含むPDBを開き、右側の「原子・結合」タブで「PDB 塩基配列」を展開します。塩基をクリックするとその残基の原子を選択します。Shift、Ctrlまたは⌘を押しながらクリックすると、選択に追加し、残基がすべて選択済みなら解除します。残基番号と挿入コードは各塩基のラベルに表示します。

`SEQRES` があればファイルに記録された配列全体を表示し、`MODRES` に対応する修飾塩基は元の塩基の文字で表示します。同じ塩基が続くなどの理由で、座標が配列内のどの位置に対応するかを一意に決められない場合は、配列上の位置を推測せず、別の「座標配列」から残基を選べます。座標のない塩基は選択できません。`SEQRES` がないPDBでは、座標のある塩基だけを表示します。
