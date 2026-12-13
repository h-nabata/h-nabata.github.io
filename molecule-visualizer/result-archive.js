/* A result archive contains selected geometries, never a connection or a serialized job. */
(function(global){
  'use strict';
  const MV=global.MoleculeVisualizer;
  const FORMAT='molecule-studio-results', VERSION=1, MAX_BYTES=32*1024*1024;
  const units={energy:'eV',length:'Å',force:'eV/Å'};
  const elements=new Set(MV.IO.ELEMENTS);
  const integer=(n,low=0,high=Number.MAX_SAFE_INTEGER)=>Number.isSafeInteger(n)&&n>=low&&n<=high;
  const array=(a,n)=>Array.isArray(a)&&a.length===n;
  const object=v=>v!==null&&typeof v==='object'&&!Array.isArray(v);
  function check(ok,field){
    if(!ok)throw Error('計算結果の'+field+'が不正です。');
  }
  function text(v,max,required=false){
    return typeof v==='string'&&v.length<=max&&(!required||!!v.trim())&&!v.includes('\0');
  }
  function checkSize(s){
    if(typeof s!=='string'||s.length>MAX_BYTES||new Blob([s]).size>MAX_BYTES)
      throw Error('計算結果ファイルの上限は32 MiBです。');
    return s;
  }
  function atomId(id){
    if(!text(id,200,true))return false;
    // The editor advances its numeric ID counter from any trailing digits.
    const suffix=id.match(/\d+$/);
    return !suffix||Number(suffix[0])<=Number.MAX_SAFE_INTEGER-1000000;
  }
  function normalize(r){
    check(object(r)&&text(r.id,300,true)&&text(r.groupId,300,true),'識別子');
    check(integer(r.savedAt,0,8640000000000000),'保存日時');
    const record={id:r.id,groupId:r.groupId,savedAt:r.savedAt};
    for(const [key,n] of Object.entries({mode:64,role:64,roleLabel:256,title:1024,engine:80,method:512,reason:512})){
      check(text(r[key],n,['mode','role','roleLabel'].includes(key)),key);
      record[key]=r[key];
    }
    if(r.note!==undefined){
      check(text(r.note,2048),'メモ');
      record.note=r.note;
    }
    check(r.energyEV===null||Number.isFinite(r.energyEV),'物理エネルギー');
    check(r.converged===null||typeof r.converged==='boolean','収束状態');
    check(r.steps===null||integer(r.steps),'ステップ数');
    check(integer(r.charge,-10000,10000)&&integer(r.multiplicity,1,10000),'電荷・多重度');
    check(integer(r.count,1)&&integer(r.index,0,r.count-1),'構造番号');
    for(const key of ['energyEV','converged','steps','charge','multiplicity','index','count'])record[key]=r[key];
    for(const key of ['biasEV','totalEV','fmax']){
      if(r[key]===undefined)continue;
      check(Number.isFinite(r[key])&&(key!=='fmax'||r[key]>=0),key);
      record[key]=r[key];
    }
    if(r.mode==='afir'||r.biasEV!==undefined||r.totalEV!==undefined)
      check(Number.isFinite(r.energyEV)&&Number.isFinite(r.biasEV)&&Number.isFinite(r.totalEV)&&
        Math.abs(r.energyEV+r.biasEV-r.totalEV)<=1e-7,'物理エネルギー・人工項・合計の対応');
    if(r.imaginaryCount!==undefined){
      check(integer(r.imaginaryCount),'虚振動数');
      record.imaginaryCount=r.imaginaryCount;
    }
    if(r.nodeId!==undefined){
      check(text(r.nodeId,200,true),'ノードID');
      record.nodeId=r.nodeId;
    }
    if(r.pathMethod!==undefined){
      check(['lup-ci-string','string'].includes(r.pathMethod),'経路の計算法');
      record.pathMethod=r.pathMethod;
    }
    if(r.endpointMode!==undefined){
      check(['relax','fixed'].includes(r.endpointMode),'端点条件');
      record.endpointMode=r.endpointMode;
    }
    const n=r.symbols?.length;
    check(Array.isArray(r.symbols)&&integer(n,1,2000)&&array(r.positions,n)&&array(r.atomIds,n),'原子数');
    check(r.symbols.every(s=>elements.has(s)),'元素記号');
    check(r.atomIds.every(atomId)&&new Set(r.atomIds).size===n,'原子ID');
    check(r.positions.every(row=>array(row,3)&&row.every(x=>Number.isFinite(x)&&Math.abs(x)<=1e6)),'原子座標');
    record.symbols=r.symbols.slice();
    record.positions=r.positions.map(row=>row.slice());
    record.atomIds=r.atomIds.slice();
    check(r.cell===null||(object(r.cell)&&array(r.cell.pbc,3)),'周期セル');
    record.cell=r.cell===null?null:MV.Periodic.cell(r.cell.vectors,r.cell.pbc);
    if(r.formalCharges!==undefined){
      check(array(r.formalCharges,n)&&r.formalCharges.every(q=>integer(q,-100,100)),'形式電荷');
      record.formalCharges=r.formalCharges.slice();
    }
    if(r.bonds!==undefined){
      check(Array.isArray(r.bonds)&&r.bonds.length<=n*16,'結合数');
      const seen=new Set();
      record.bonds=r.bonds.map(b=>{
        check(array(b,3),'結合');
        const [i,j,order]=b;
        check(integer(i,0,n-1)&&integer(j,0,n-1)&&i!==j&&[1,1.5,2,3].includes(order),'結合');
        const key=Math.min(i,j)*n+Math.max(i,j);
        check(!seen.has(key),'結合の重複');
        seen.add(key);
        return [i,j,order];
      });
    }
    return record;
  }

  function recordsOf(records){
    check(Array.isArray(records)&&integer(records.length,1,10000),'件数（1〜10,000件）');
    const ids=new Set();
    let atoms=0;
    return records.map((r,i)=>{
      try{
        const record=normalize(r);
        check(!ids.has(record.id),'ID（重複）');
        ids.add(record.id);
        atoms+=record.symbols.length;
        check(atoms<=250000,'合計原子数（上限250,000）');
        return record;
      }catch(e){throw Error((i+1)+'件目のデータを確認してください。'+e.message);}
    });
  }
  function stringify(records){
    return checkSize(JSON.stringify({format:FORMAT,version:VERSION,units,records:recordsOf(records)})+'\n');
  }
  // The single-job download predates collection IDs. Keep re-import idempotent
  // without retaining input parameters, file names or any connection data.
  function fromJob(job){
    const rows=MV.ResultExtract.extract(job.result,{data:job.input});
    let a=2166136261,b=5381;
    for(const row of rows){
      const s=JSON.stringify([row.mode,row.role,row.index,row.engine,row.method,row.symbols,row.atomIds,
        row.positions,row.cell,row.bonds,row.formalCharges,row.charge,row.multiplicity,row.energyEV,row.biasEV,row.totalEV,
        row.converged,row.reason,row.steps,row.pathMethod,row.endpointMode,row.imaginaryCount]);
      for(let i=0;i<s.length;i++){
        a=Math.imul(a^s.charCodeAt(i),16777619);
        b=Math.imul(b,33)^s.charCodeAt(i);
      }
    }
    const groupId='report-'+(a>>>0).toString(36)+'-'+(b>>>0).toString(36), savedAt=Date.now();
    return recordsOf(rows.map(row=>({...row,groupId,savedAt,id:groupId+':'+row.role+':'+row.index})));
  }
  function parse(s){
    checkSize(s);
    let file;
    try{file=JSON.parse(s.replace(/^\uFEFF/,''));}
    catch{throw Error('JSONを読み取れません。構造を含む計算結果JSONを選択してください。');}
    if(object(file)&&file.format===undefined&&object(file.input)&&object(file.result))return fromJob(file);
    if(file?.format!==FORMAT||file.version!==VERSION)throw Error('未対応の計算結果ファイルまたはバージョンです。');
    check(Object.entries(units).every(([key,v])=>file.units?.[key]===v),'単位');
    return recordsOf(file.records);
  }
  function quote(value){
    let s=String(value??'');
    // Escape spreadsheet formulas only in text fields. Negative energies remain numbers.
    if(typeof value==='string'&&/^[\s\u0000-\u001f]*[=+@\-＝＋＠－]/.test(s))s="'"+s;
    return '"'+s.replaceAll('"','""')+'"';
  }
  function csv(records){
    const rows=[['id','group_id','saved_at_utc','title','note','mode','path_method','role','role_label',
      'frame','frames','node_id','endpoint_mode','engine','method','atoms','charge','multiplicity',
      'physical_energy_eV','bias_eV','total_energy_eV','fmax_eV_A','converged','reason','steps','imaginary_count']];
    for(const r of recordsOf(records))rows.push([r.id,r.groupId,new Date(r.savedAt).toISOString(),r.title,r.note,
      r.mode,r.pathMethod,r.role,r.roleLabel,r.index+1,r.count,r.nodeId,r.endpointMode,r.engine,r.method,
      r.symbols.length,r.charge,r.multiplicity,r.energyEV,r.biasEV,r.totalEV,r.fmax,r.converged,r.reason,r.steps,r.imaginaryCount]);
    return checkSize('\uFEFF'+rows.map(row=>row.map(quote).join(',')).join('\r\n')+'\r\n');
  }
  MV.ResultArchive={FORMAT,VERSION,MAX_BYTES,normalize,stringify,parse,csv};
})(window);
