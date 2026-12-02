'use strict';
self.window=self;
importScripts('./model.js?v=pdb-sequence-20261202','./bonding.js?v=polymer-61','./geometry.js?v=audit-20261201','./io.js?v=integrity-20261202','./molfile.js?v=copolymer-20261202','./periodic.js?v=pdb-sequence-20261202','./formats.js?v=pdb-sequence-20261202','./solvent.js?v=1');
self.onmessage=e=>{
  try{
    const {solute,text,options}=e.data;
    const {Model,Formats,Solvent}=self.MoleculeVisualizer;
    const format=Formats.detect(text);
    if(!['xyz','mol','sdf'].includes(format))throw Error('溶媒の入力形式はXYZ / MOL / SDFにしてください。');
    const template=Formats.parse(text,format);
    const result=Solvent.pack(Model.createState(solute),template,options,placed=>{
      if(placed%5===0||placed===options.count)self.postMessage({placed});
    });
    self.postMessage({result});
  }catch(error){self.postMessage({error:error.message||String(error)});}
};
