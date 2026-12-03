// Same three verified papers as DEMO_RIS. See SOURCES.md for publisher links.
// TeX accents, protected capitalization and a leading-zero article number are
// intentional: they demonstrate BibTeX import without any remote lookup.
export const BIBTEX_SAMPLES = [String.raw`@article{Henkelman2000,
  author = {Henkelman, Graeme and Uberuaga, Blas P. and J{\'o}nsson, Hannes},
  title = {A climbing image nudged elastic band method for finding saddle points and minimum energy paths},
  journal = {The Journal of Chemical Physics},
  shortjournal = {J. Chem. Phys.},
  year = {2000},
  volume = {113},
  number = {22},
  pages = {9901--9904},
  doi = {10.1063/1.1329672}
}`,
String.raw`@article{Mardirossian2015,
  author = {Mardirossian, Narbe and Head-Gordon, Martin},
  title = {Mapping the genome of meta-generalized gradient approximation density functionals: The search for {B97M-V}},
  journal = {The Journal of Chemical Physics},
  shortjournal = {J. Chem. Phys.},
  year = {2015},
  volume = {142},
  number = {7},
  pages = {074111},
  doi = {10.1063/1.4907719}
}`,
String.raw`@article{Batzner2022,
  author = {Batzner, Simon and Musaelian, Albert and Sun, Lixin and Geiger, Mario and Mailoa, Jonathan P. and Kornbluth, Mordechai and Molinari, Nicola and Smidt, Tess E. and Kozinsky, Boris},
  title = {{E(3)}-equivariant graph neural networks for data-efficient and accurate interatomic potentials},
  journal = {Nature Communications},
  shortjournal = {Nat. Commun.},
  year = {2022},
  volume = {13},
  pages = {2453},
  doi = {10.1038/s41467-022-29939-5}
}`];
export const DEMO_BIBTEX = BIBTEX_SAMPLES.join('\n\n') + '\n';
