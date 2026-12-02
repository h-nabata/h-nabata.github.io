'use strict';
self.window=self;
importScripts('./model.js?v=pdb-sequence-20261202','./bonding.js?v=polymer-61','./io.js?v=integrity-20261202','./molfile.js?v=copolymer-20261202','./polymer-builder.js?v=20261202');
self.onmessage=event=>{
  try {
    const {items,options}=event.data;
    self.postMessage({state:MoleculeVisualizer.PolymerBuilder.build(items,options)});
  } catch(error){self.postMessage({error:error.message});}
};
