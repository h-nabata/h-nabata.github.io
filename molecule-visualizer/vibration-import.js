/* Read reported Cartesian displacement vectors. No Hessian diagonalization is done here. */
(function(global){
  'use strict';
  const MV=global.MoleculeVisualizer;
  const BOHR=.529177210903, MEV_PER_WAVENUMBER=.1239841984332, MAX_ATOMS=2000;
  const frequencyHeader=/^\s*Frequencies\s+--+\s+(.+)/i;
  const split=text=>String(text).replace(/^\uFEFF/,'').replace(/\r\n?|[\u0085\u2028\u2029]/g,'\n').split('\n');
  const tokens=line=>(line||'').trim().split(/\s+/).filter(Boolean);

  function numeric(raw){
    if(!/^[+-]?(?:\d+\.?\d*|\.\d+)(?:[eEdD][+-]?\d+)?$/.test(raw))throw Error('振動解析ファイルに不正な数値があります。');
    const value=Number(raw.replace(/[dD]/,'e'));
    if(!Number.isFinite(value))throw Error('振動解析ファイルの数値が範囲外です。');
    return value;
  }

  function integer(raw,min,max){
    if(!/^\d+$/.test(raw)||Number(raw)<min||Number(raw)>max)throw Error('振動解析ファイルの番号または件数が不正です。');
    return Number(raw);
  }

  function gaussianOrientations(text){
    const lines=Array.isArray(text)?text:split(text), frames=[];
    let job=0, charge, multiplicity;
    for(let i=0;i<lines.length;i++){
      if(/^\s*(?:--Link1--\s*$|Link1:\s*Proceeding to internal job step)/i.test(lines[i]))job++;
      const electronic=lines[i].match(/^\s*Charge\s*=\s*([+-]?\d+)\s+Multiplicity\s*=\s*(\d+)\s*$/);
      if(electronic){charge=Number(electronic[1]);multiplicity=Number(electronic[2]);}
      const label=lines[i].match(/^\s*(Standard|Input|Z-Matrix) orientation:\s*$/);
      if(!label)continue;
      let j=i+1, separators=0;
      const separator=line=>/^\s*-{3,}\s*$/.test(line);
      while(j<lines.length&&j<=i+10&&separators<2)if(separator(lines[j++]))separators++;
      if(separators!==2)continue;
      const numbers=[],positions=[];
      while(j<lines.length&&!separator(lines[j])){
        const row=tokens(lines[j++]);
        if(row.length!==6||Number(row[0])!==numbers.length+1)break;
        const z=Number(row[1]);
        if(!Number.isInteger(z)||!MV.IO.ELEMENTS[z-1])break;
        let point;
        try{point=row.slice(3).map(numeric);}catch(_error){break;}
        numbers.push(z);positions.push(point);
      }
      if(!separator(lines[j]||'')||!numbers.length)continue;
      frames.push({kind:label[1],numbers,symbols:numbers.map(z=>MV.IO.ELEMENTS[z-1]),positions,line:i,end:j,job,charge,multiplicity});
      i=j;
    }
    return frames;
  }

  function gaussianModeBlock(lines,start,last,frame){
    const frequencies=tokens(lines[start].match(frequencyHeader)[1]).map(numeric);
    if(frequencies.length<1||frequencies.length>5)throw Error('Gaussianの振動数表の列数が不正です。');
    let row=start+1, intensities=Array(frequencies.length).fill(null), precise=false;
    for(;row<last;row++){
      if(/^\s*Atom\s+AN\s+X\s+Y\s+Z\b/i.test(lines[row]))break;
      if(/^\s*Coord\s+Atom\s+Element:/i.test(lines[row])){precise=true;break;}
      const ir=lines[row].match(/^\s*IR Inten(?:sities)?\s+--+\s+(.+)/i);
      if(ir){
        intensities=tokens(ir[1]).map(numeric);
        if(intensities.length!==frequencies.length||intensities.some(value=>value<0))throw Error('GaussianのIR強度と振動数が対応していません。');
      }
    }
    if(row===last)throw Error('Gaussianの振動モードの変位表を確認できません。');
    const modes=frequencies.map(()=>[]);
    for(let i=0;i<frame.numbers.length;i++){
      if(precise){
        const columns=modes.map(()=>[]);
        for(let k=0;k<3;k++){
          const parts=tokens(lines[++row]);
          if(row>=last||parts.length!==3+modes.length||Number(parts[0])!==k+1||Number(parts[1])!==i+1||Number(parts[2])!==frame.numbers[i])
            throw Error('Gaussianの高精度変位表が解析時の原子順と一致しません。');
          parts.slice(3).forEach((value,j)=>columns[j].push(numeric(value)));
        }
        modes.forEach((mode,j)=>mode.push(columns[j]));
      }else{
        const parts=tokens(lines[++row]);
        if(row>=last||parts.length!==2+3*modes.length||Number(parts[0])!==i+1||Number(parts[1])!==frame.numbers[i])
          throw Error('Gaussianの変位表が解析時の原子順と一致しません。');
        modes.forEach((mode,j)=>mode.push(parts.slice(2+3*j,5+3*j).map(numeric)));
      }
    }
    return {frequencies,modes,intensities,precise};
  }

  function gaussianModeCount(positions){
    const n=positions.length;
    if(n<2)return 0;
    const delta=positions.slice(1).map(point=>point.map((x,i)=>x-positions[0][i]));
    const axis=delta.find(v=>Math.hypot(...v)>1e-7);
    const linear=axis&&delta.every(v=>Math.hypot(...v.map((x,i)=>x*axis[(i+1)%3]-v[(i+1)%3]*axis[i]))<=1e-6*Math.hypot(...axis)*Math.max(1,Math.hypot(...v)));
    return 3*n-(linear?5:6);
  }

  function gaussian(lines,filename){
    const frames=gaussianOrientations(lines);
    if(!frames.length)throw Error('振動解析に対応するGaussianのCartesian座標表が見つかりません。');
    const groups=[];
    let frameIndex=-1, group=null;
    for(let i=0;i<lines.length;i++){
      if(/^\s*Harmonic frequencies\b/i.test(lines[i]))group=null;
      if(!frequencyHeader.test(lines[i]))continue;
      while(frameIndex+1<frames.length&&frames[frameIndex+1].end<i)frameIndex++;
      if(frameIndex<0)throw Error('Gaussianの振動モードに先行するCartesian座標がありません。');
      const frame=frames[frameIndex];
      if(frame.positions.length>MAX_ATOMS)throw Error('読み込める振動モードは2000原子までです。');
      let end=i+1;
      while(end<lines.length&&!frequencyHeader.test(lines[end])&&!/^\s*(?:Harmonic frequencies\b|(?:Standard|Input|Z-Matrix) orientation:)/i.test(lines[end]))end++;
      const block=gaussianModeBlock(lines,i,end,frame);
      if(!group||group.frame!==frame||group.precise!==block.precise){
        group={frame,precise:block.precise,frequencies:[],modes:[],intensities:[]};
        groups.push(group);
      }
      group.frequencies.push(...block.frequencies);
      group.modes.push(...block.modes);
      group.intensities.push(...block.intensities);
    }
    let latest=groups.at(-1);
    if(!latest||latest.modes.length!==gaussianModeCount(latest.frame.positions))
      throw Error('Gaussianの最後の振動解析でモード数と分子構造が一致しません。');
    // Freq=HPModes prints a second copy of the same analysis in lower precision.
    const previous=groups.at(-2);
    if(previous?.frame===latest.frame&&previous.precise&&!latest.precise&&
      previous.frequencies.length===latest.frequencies.length&&previous.frequencies.every((f,i)=>Math.abs(f-latest.frequencies[i])<.01)){
      latest={...latest,modes:previous.modes,intensities:latest.intensities.map((v,i)=>v??previous.intensities[i])};
    }
    const {frame,frequencies,modes,intensities}=latest;
    return build({symbols:frame.symbols,positions:frame.positions,frequencies,modes,intensities,
      metadata:{totalCharge:frame.charge,multiplicity:frame.multiplicity},filename,label:'Gaussian振動解析'});
  }

  function hessSections(lines){
    const sections=new Map();
    let rows;
    for(const line of lines){
      const name=line.match(/^\s*\$([a-z_]+)\s*$/i)?.[1].toLowerCase();
      if(name){rows=[];sections.set(name,rows);}
      else if(rows&&line.trim()&&!line.trimStart().startsWith('#'))rows.push(tokens(line));
    }
    return sections;
  }

  function hessModes(rows,dimension){
    if(!rows?.length||rows[0].length!==2||rows[0].some(value=>Number(value)!==dimension))throw Error('ORCAの正規モード行列の次元が一致しません。');
    const modes=new Map();
    for(let row=1;row<rows.length;){
      const keys=rows[row++].map(raw=>integer(raw,0,dimension-1));
      if(!keys.length||row+dimension>rows.length)throw Error('ORCAの正規モード行列が途中で切れています。');
      for(const key of keys){
        if(modes.has(key))throw Error('ORCAの正規モード行列に重複列があります。');
        modes.set(key,[]);
      }
      for(let i=0;i<dimension;i++){
        const line=rows[row++];
        if(line.length!==keys.length+1||integer(line[0],0,dimension-1)!==i)throw Error('ORCAの正規モード行列の行番号が一致しません。');
        keys.forEach((key,j)=>modes.get(key).push(numeric(line[j+1])));
      }
    }
    if(modes.size!==dimension)throw Error('ORCAの正規モード行列に不足列があります。');
    return Array.from({length:dimension},(_,i)=>{
      const mode=modes.get(i);
      return Array.from({length:dimension/3},(_,j)=>mode.slice(3*j,3*j+3));
    });
  }

  function hessIR(rows,frequencies){
    // Six-column ORCA output: frequency, eps, integrated km/mol, and transition dipole XYZ.
    // Older five-column tables do not state the same intensity unambiguously.
    if(!rows?.length||Number(rows[0][0])!==frequencies.length||rows.length!==frequencies.length+1||
      rows.slice(1).some(row=>row.length!==6))return undefined;
    return rows.slice(1).map((row,i)=>{
      if(frequencies[i]<=0)return null;
      if(Math.abs(numeric(row[0])-frequencies[i])>.011)throw Error('ORCAのIR強度表と振動数表が一致しません。');
      const intensity=numeric(row[2]);
      if(intensity<0)throw Error('ORCAのIR強度に負の値があります。');
      return intensity;
    });
  }

  function orca(lines,filename){
    const sections=hessSections(lines), atoms=sections.get('atoms');
    if(!sections.has('orca_hessian_file')||!atoms?.length)throw Error('ORCA .hess の原子情報が見つかりません。');
    const n=integer(atoms[0][0],1,MAX_ATOMS), dimension=3*n, symbols=[],positions=[],masses=[];
    if(atoms.length!==n+1)throw Error('ORCAの原子数が一致しません。');
    for(const row of atoms.slice(1)){
      if(row.length!==5||!MV.IO.ELEMENTS.includes(row[0]))throw Error('ORCAの元素名または座標が不正です。');
      symbols.push(row[0]);masses.push(numeric(row[1]));positions.push(row.slice(2).map(value=>numeric(value)*BOHR));
    }
    if(masses.some(mass=>mass<=0))throw Error('ORCAの原子質量が不正です。');
    const values=sections.get('vibrational_frequencies');
    if(values?.length!==dimension+1||Number(values[0][0])!==dimension)throw Error('ORCAの振動数の件数が構造と一致しません。');
    const frequencies=values.slice(1).map((row,i)=>{
      if(row.length!==2||integer(row[0],0,dimension-1)!==i)throw Error('ORCAの振動数表のモード番号が一致しません。');
      return numeric(row[1]);
    });
    const all=hessModes(sections.get('normal_modes'),dimension), ir=hessIR(sections.get('ir_spectrum'),frequencies);
    // ORCA writes zero placeholder columns for projected translations and rotations.
    const kept=all.map((mode,i)=>i).filter(i=>frequencies[i]!==0||all[i].some(p=>p.some(x=>x!==0)));
    if(kept.some(i=>!all[i].some(p=>p.some(x=>x!==0))))throw Error('ORCAの非ゼロ振動数に変位ベクトルがありません。');
    return build({symbols,positions,frequencies:kept.map(i=>frequencies[i]),modes:kept.map(i=>all[i]),
      intensities:ir&&kept.map(i=>ir[i]),modeNumbers:kept,metadata:{vibrationMassesAMU:masses},filename,label:'ORCA振動解析'});
  }

  function resultJSON(text,filename,explicit){
    let root;
    try{root=JSON.parse(text);}catch(error){if(explicit)throw Error('振動解析JSONを読み込めません。');return null;}
    const nested=root?.result;
    const v=root?.schema==='molecule-vibrations/1'?root:nested?.vibrations;
    if(!v){if(explicit)throw Error('振動解析JSONに正規モードが含まれていません。');return null;}
    const {symbols,positions}=v;
    const cell=nested?.cell||root.input?.cell||v.cell;
    if(v.spectrum==='gamma'&&!cell?.pbc?.some(Boolean))throw Error('Γ点の振動解析JSONに周期セルがありません。');
    const state=structure(symbols,positions,filename,{cell:cell?MV.Periodic.cell(cell.vectors,cell.pbc):null,
      totalCharge:root.input?.charge,multiplicity:root.input?.multiplicity});
    MV.VibrationUI.validate(v,nested?.symbols??symbols,nested?.images?.[0]??positions,nested?root.input:undefined);
    if(v.spectrum==='gamma'){
      const fixed=symbols.map((_,i)=>i).filter(i=>!v.activeAtoms.includes(i));
      if(fixed.some(i=>v.modes.some(mode=>mode[i].some(x=>x!==0))))throw Error('Γ点モードの固定原子に変位が含まれています。');
      if(fixed.length)MV.Constraints?.attach(state,fixed);
    }
    return {state,vibrations:v,summary:'振動解析JSON'};
  }

  function structure(symbols,positions,filename,metadata){
    if(!Array.isArray(symbols)||!symbols.length||symbols.length>MAX_ATOMS||!Array.isArray(positions)||
      positions.length!==symbols.length||symbols.some(symbol=>!MV.IO.ELEMENTS.includes(symbol))||
      positions.some(p=>!Array.isArray(p)||p.length!==3||p.some(x=>!Number.isFinite(x))))
      throw Error('振動解析の元素・座標の対応が不正です。');
    const atoms=symbols.map((element,i)=>{
      const [x,y,z]=positions[i];
      return {element,x,y,z};
    });
    const state=MV.Model.createState({atoms,metadata:{title:filename,sourceFile:filename,sourceFormat:'vibration',...metadata}});
    MV.Bonding.refreshInferredBonds(state);
    return state;
  }

  function build({symbols,positions,frequencies,modes,intensities,modeNumbers,metadata,filename,label}){
    if(!modes.length||modes.some(mode=>!mode.some(p=>p.some(x=>x!==0))))throw Error('アニメーションに使える振動モードがありません。');
    const frequenciesCM=frequencies.map(Math.abs), imaginary=frequencies.map(f=>f<0);
    const vibrations={schema:'molecule-vibrations/1',status:'completed',spectrum:'imported',
      units:{frequency:'cm^-1',quantum:'meV'},symbols,positions,frequenciesCM,imaginary,modes,modeNumbers,
      quantaMEV:frequenciesCM.map(f=>f*MEV_PER_WAVENUMBER),
      ...(intensities?.some(Number.isFinite)?{irIntensitiesKMmol:intensities}:{})};
    return {state:structure(symbols,positions,filename,metadata),vibrations,summary:label};
  }

  function parse(text,filename=''){
    if(/\.json$/i.test(filename))return resultJSON(text,filename,/\.(?:vib|vibrations)\.json$/i.test(filename));
    const lines=split(text);
    if(/\.hess$/i.test(filename)||lines.some(line=>/^\s*\$orca_hessian_file\s*$/i.test(line)))return orca(lines,filename);
    if(lines.some(line=>frequencyHeader.test(line)))return gaussian(lines,filename);
    return null;
  }

  MV.VibrationImport={parse,gaussianOrientations};
})(window);
