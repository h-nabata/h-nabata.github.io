/* Sequence controls for the currently rendered PDB structure. */
(function(global){
  'use strict';
  const MV=global.MoleculeVisualizer;
  const pageSize=144,byId=id=>document.getElementById(id);
  let currentPage=0,sourceKey='',displayKey='',visible=[];
  function sync(state,selected,preview){
    const panel=byId('pdbSequencePanel');
    if(!panel)return;
    const rows=MV.Formats.nucleotideSequences(state);
    panel.hidden=!rows.length;
    if(!rows.length){
      currentPage=0;sourceKey='';displayKey='';visible=[];
      byId('pdbSequenceRows').replaceChildren();
      return;
    }
    const key=JSON.stringify(rows.map(row=>[row.chain,row.segment,row.declared,row.residues.map(r=>[r.atomIds[0],r.residue,r.base,r.sequence,r.insertion])]));
    if(key!==sourceKey){sourceKey=key;currentPage=0;}
    const count=rows.reduce((n,row)=>n+row.residues.length,0),pages=Math.ceil(count/pageSize);
    currentPage=Math.max(0,Math.min(currentPage,pages-1));
    const begin=currentPage*pageSize,end=begin+pageSize;
    const view=byId('pdbSequenceRows'),newDisplayKey=sourceKey+'#'+currentPage;
    const rebuild=newDisplayKey!==displayKey;
    if(rebuild){displayKey=newDisplayKey;view.replaceChildren();}
    visible=[];
    let offset=0;
    for(const row of rows){
      const from=Math.max(0,begin-offset),to=Math.min(row.residues.length,end-offset);
      offset+=row.residues.length;
      if(from>=to)continue;
      let group;
      if(rebuild){
        const label=document.createElement('p');
        label.className='mv-small mv-sequence-label';
        const segment=typeof row.segment==='number'?'（区間 '+(row.segment+1)+'）':'（周期像）';
        label.textContent='鎖 '+(row.chain.trim()||'（空欄）')+(row.declared?' · SEQRES':' '+segment+' · 座標配列')+' · '+(from+1)+'–'+to+' / '+row.residues.length;
        group=document.createElement('div');group.className='mv-sequence-bases';
        view.append(label,group);
      }
      for(let i=from;i<to;i++){
        const residue=row.residues[i],index=visible.push(residue)-1;
        if(!rebuild)continue;
        const button=document.createElement('button');
        button.type='button';button.className='mv-btn mv-sequence-base';
        button.dataset.residueIndex=String(index);button.textContent=residue.base;
        const position=row.declared?'SEQRES '+(i+1):'';
        const coord=residue.atomIds.length?'残基 '+residue.sequence+residue.insertion:'選択できる座標なし';
        const label=[row.chain.trim()?'鎖 '+row.chain:'鎖名なし',position,residue.residue,coord].filter(Boolean).join(' · ');
        button.title=label;button.setAttribute('aria-label',label);
        if(!residue.atomIds.length)button.classList.add('mv-sequence-unmapped');
        group.append(button);
      }
    }
    view.querySelectorAll('button').forEach((button,i)=>{
      const {atomIds}=visible[i],n=atomIds.reduce((sum,id)=>sum+Number(selected.has(id)),0);
      const pressed=n===0?'false':n===atomIds.length?'true':'mixed';
      if(button.getAttribute('aria-pressed')!==pressed)button.setAttribute('aria-pressed',pressed);
      button.disabled=Boolean(preview)||!atomIds.length;
    });
    byId('pdbSequencePages').hidden=pages<2;
    byId('pdbSequencePrev').disabled=currentPage===0;
    byId('pdbSequenceNext').disabled=currentPage===pages-1;
    byId('pdbSequencePage').textContent=(currentPage+1)+' / '+pages;
    byId('pdbSequenceStatus').textContent=preview?'プレビュー中は残基を選択できません。':
      rows.some(row=>row.unmapped)?'SEQRESとの対応が一意に決まらない残基は、座標配列の行から選択できます。':'';
  }

  function wire(select,refresh){
    byId('pdbSequenceRows').addEventListener('click',event=>{
      const button=event.target.closest('button[data-residue-index]');
      if(!button||button.disabled)return;
      const residue=visible[Number(button.dataset.residueIndex)];
      if(residue?.atomIds.length)select(residue,event);
    });
    byId('pdbSequencePrev').addEventListener('click',()=>{currentPage--;refresh();});
    byId('pdbSequenceNext').addEventListener('click',()=>{currentPage++;refresh();});
  }
  MV.PDBSequenceUI={sync,wire};
})(window);
