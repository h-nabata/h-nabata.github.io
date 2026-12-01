'use strict';
self.window=self;
importScripts('./model.js?v=audit-20261201','./bonding.js?v=performance-41','./geometry.js?v=audit-20261201','./io.js?v=15','./periodic.js?v=audit-20261201','./ring-conformers.js?v=15','./constraints.js?v=audit-20261201','./generation.js?v=audit-20261201');
self.onmessage=e=>{
  try{const {kind,state,end,options}=e.data,G=self.MoleculeVisualizer.Generation,progress=value=>self.postMessage({progress:value});const result=kind==='random'?G.randomStructures(state,options,progress):G.path(state,end,options,progress);self.postMessage({result});}
  catch(error){self.postMessage({error:error.message||String(error)});}
};
