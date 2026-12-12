'use strict';
self.window=self;
importScripts('./model.js?v=pdb-sequence-20261202','./bonding.js?v=relax-20261212',
  './geometry.js?v=audit-20261201','./io.js?v=integrity-20261202','./periodic.js?v=pdb-sequence-20261202',
  './constraints.js?v=periodic-124','./optimization.js?v=periodic-124','./relax.js?v=relax-20261212');
self.onmessage=function(e){
  try{self.postMessage({result:self.MoleculeRelax(e.data,self.MoleculeVisualizer.Bonding.COVALENT_RADII,(e.data.metadata?.cell?self.MoleculeVisualizer.Periodic.prepareMinimumImage(e.data.metadata.cell):self.MoleculeVisualizer.Periodic.minimumImage))});}
  catch(error){self.postMessage({error:error.message||String(error)});}
};
