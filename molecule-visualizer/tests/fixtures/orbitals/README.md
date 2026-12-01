# H₂軌道の検査用データ

PySCF 2.15.1で、核間距離1.4 BohrのH₂をRHF/STO-3Gで計算した。全エネルギーは−1.1167143251 Eh、軌道エネルギーは−0.57820298 Ehと0.67026777 Eh。研究構造を含まない、このテスト用に作成したデータである。

- `h2-sto3g.fchk` はPySCFが得た正規化済みの縮約係数、原始Gaussian指数、軌道係数をテキストのFCHK形式で記録したもの。Gaussianの実行ファイルは生成に使っていない。
- `h2-sto3g-lumo.cube` は同じ計算のLUMO係数を `pyscf.tools.cubegen.orbital` で格子（11×11×13点、余白2.7 Bohr）に評価したもの。コメントと末尾空白を整え、格子の値は生成時の桁数を保っている。

`orbitals.test.cjs` では、CUBEに記録された原点と刻み幅を使い、格子全1,573点でFCHKから再計算した振幅を比較する。最大絶対差は2.13×10⁻⁶ Bohr⁻³ᐟ²。テキスト形式のCUBEで丸められた格子と振幅を比較するため、3×10⁻⁶ Bohr⁻³ᐟ²を許容する。[PySCFのCUBE出力](https://pyscf.org/pyscf_api_docs/pyscf.tools.html#pyscf.tools.cubegen.orbital)
