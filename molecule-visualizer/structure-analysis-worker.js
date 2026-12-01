/* Keep RMSD clustering off the renderer's main thread. */
importScripts('./structure-analysis.js?v=structural-view-20261202');
self.onmessage=function(event){
  try{self.postMessage({result:self.MoleculeVisualizer.StructureAnalysis.deduplicate(event.data.images,event.data.options)});}
  catch(error){self.postMessage({error:error.message});}
};
