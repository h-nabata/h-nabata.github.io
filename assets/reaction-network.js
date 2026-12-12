(() => {
  const nodeFile=document.getElementById("network-node-file");
  const edgeFile=document.getElementById("network-edge-file");
  const nodeText=document.getElementById("network-node-text");
  const edgeText=document.getElementById("network-edge-text");
  const mapping=document.getElementById("network-mapping");
  const status=document.getElementById("network-status");
  const view=document.getElementById("network-view");
  const svg=document.getElementById("network-svg");
  if(!svg) return;
  const NS="http://www.w3.org/2000/svg";
  let nodesTable=null, edgesTable=null, graph=null, drawn=[];
  let viewBox={x:0,y:0,w:1200,h:800};
  let drag=null;

  const $ = name => document.getElementById('network-' + name);
  const range = $('ea-filter'), output = $('ea-value'), showUnknown = $('show-unknown');
  const sources = [
    {name:'NODE', file:nodeFile, text:nodeText, header:$('node-header')},
    {name:'EDGE', file:edgeFile, text:edgeText, header:$('edge-header')}
  ];

  function splitRow(line,delimiter,index) {
    if(delimiter==="whitespace") return line.trim().split(/\s+/);
    const out=[]; let cell="",quoted=false;
    for(let i=0;i<line.length;i++){
      const ch=line[i];
      if(ch==='"'&&(quoted||!cell.trim())){
        if(quoted&&line[i+1]==='"'){cell+='"';i++;}else quoted=!quoted;
      }else if(ch===delimiter&&!quoted){out.push(cell.trim());cell="";}
      else cell+=ch;
    }
    if(quoted)throw Error(index+"行目の引用符が閉じていません。1行に1件ずつ入力してください。");
    out.push(cell.trim());
    return out;
  }

  function parseTable(text, mode) {
    const headerWord=/^(?:id|eq(?:_?id)?|node(?:_?id)?|number|index|source|src|from|target|dst|to|edge|ts|pt|ea|barrier|energy|name|label|connection|activation|smaller)(?:\s|[_-]|$)/i;
    const lines=text.replace(/^\uFEFF/,"").replace(/\r\n?/g,"\n").split("\n");
    const rows=[];
    let width=0, delimiter, header=false;
    for(let i=0;i<lines.length;i++){
      let line=lines[i];
      if(!line.trim())continue;
      const comment=/^\s*[#;]/.test(line);
      if(comment){
        if(rows.length||mode==='no')continue;
        line=line.replace(/^\s*[#;]+[ \t]*/,'');
        if(mode==='auto'&&!headerWord.test(line.split(/[,\t ]/,1)[0]))continue;
      }
      const sep=delimiter??(line.includes("\t")?"\t":line.includes(",")?",":"whitespace");
      const cells=splitRow(line,sep,i+1);
      if(!cells.some(Boolean))continue;
      if(!rows.length){
        // '# ID Label' is a heading. Descriptive comments before it are not rows.
        if(comment&&mode==='auto'&&!cells.slice(1).some(name=>headerWord.test(name)))continue;
        delimiter=sep;
        const dataId=/^(?:(?:eq|pt|ts)[ _-]*)?\d+$/i.test(cells[0]);
        header=mode==='yes'||(mode==='auto'&&!dataId&&cells.some(name=>headerWord.test(name)));
      }
      width=Math.max(width,cells.length);
      rows.push({cells,line:i+1});
    }
    if(!rows.length)return null;
    const names=Array.from({length:width},(_,i)=>(header&&rows[0].cells[i])||"列 "+(i+1));
    return {names,data:header?rows.slice(1):rows,header};
  }

  function idKey(value) {
    const raw=value.trim().replace(/^(["'])(.*)\1$/,'$2').trim();
    const eq=raw.match(/^(?:EQ[ _]*)?(\d+)$/i);
    return eq?eq[1].replace(/^0+(?=\d)/,""):raw;
  }

  function activationEnergy(value) {
    // Do not extract a number from malformed identifiers, exponents or missing values.
    if(!/^[+-]?(?:(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d*)?|\.\d+)(?:[EeDd][+-]?\d+)?$/.test(value))return null;
    const energy=Number(value.replace(/,/g,'').replace(/[dD]/,'E'));
    return Number.isFinite(energy)?energy:null;
  }

  function columnIndex(table,regex,fallback) {
    const i=table.names.findIndex(x=>regex.test(x));
    return i>=0?i:fallback;
  }

  function optionSelect(id,table,selected,allowNone=false) {
    const el=$(id);
    const signature=JSON.stringify(table.names);
    if(el.dataset.columns===signature)return;
    el.dataset.columns=signature;
    el.replaceChildren();
    if(allowNone)el.append(new Option("使用しない","-1"));
    table.names.forEach((name,i)=>el.append(new Option((i+1)+": "+name,String(i))));
    el.value=String(selected);
  }

  function invalidate() {
    graph=null;drawn=[];drag=null;view.hidden=true;svg.replaceChildren();
  }

  function prepMapping() {
    invalidate();
    mapping.hidden=true;
    const problem=sources.find(s=>s.error);
    if(problem){status.textContent=problem.name+' '+problem.error;return;}
    if(sources.some(s=>s.reading)){status.textContent='ファイルを読み込んでいます。';return;}
    [nodesTable,edgesTable]=sources.map(s=>s.table);
    if(!nodesTable||!edgesTable){status.textContent="NODEとEDGEの両方の表を読み込んでください。";return;}
    if(!nodesTable.data.length||!edgesTable.data.length){status.textContent="見出しの指定とデータ行を確認してください。";return;}
    if(edgesTable.names.length<2){status.textContent="EDGEの始点と終点には別々の列が必要です。区切り文字を確認してください。";return;}
    optionSelect("node-id-col",nodesTable,columnIndex(nodesTable,/^(?:id|eq|node|number|index)(?:[_ -]?id)?$/i,0));
    optionSelect("node-label-col",nodesTable,columnIndex(nodesTable,/(name|label|title|structure|species)/i,-1),true);
    const from=columnIndex(edgesTable,/^(source|src|from|start|node[ _-]?a|eq[ _-]?a|initial)(?:\b|_)/i,0);
    const to=columnIndex(edgesTable,/^(target|dst|to|end|node[ _-]?b|eq[ _-]?b|final)(?:\b|_)/i,from===1?0:1);
    const barrier=columnIndex(edgesTable,/(^|\b|_)(ea|barrier|activation)(\b|_)/i,-1);
    optionSelect("edge-source-col",edgesTable,from);
    optionSelect("edge-target-col",edgesTable,to);
    optionSelect("edge-ea-col",edgesTable,barrier,true);
    mapping.hidden=false;
    status.textContent=sources.map(s=>s.name+" "+s.table.data.length+"行（見出し"+(s.table.header?"あり":"なし")+"）").join("、")+"。列の対応を確認してください。";
  }

  function parseSource(source) {
    source.table=null;
    source.error='';
    try{source.table=parseTable(source.text.value,source.header.value);}
    catch(error){source.error=error.message;}
    prepMapping();
  }

  for(const source of sources){
    let revision=0;
    source.file.addEventListener('change',async()=>{
      const file=source.file.files[0];
      if(!file)return;
      const request=++revision;
      source.reading=true;
      source.error='';
      prepMapping();
      try{
        const data=await file.text();
        if(request!==revision)return;
        source.text.value=data;
        source.reading=false;
        parseSource(source);
      }catch{
        if(request!==revision)return;
        source.reading=false;
        source.error="ファイルを読み込めませんでした。テキストを貼り付けるか、もう一度選択してください。";
        source.file.value='';
        prepMapping();
      }
    });
    source.text.addEventListener('input',()=>{
      ++revision;
      source.reading=false;
      source.file.value='';
      parseSource(source);
    });
    source.header.addEventListener('change',()=>parseSource(source));
  }
  mapping.addEventListener('change',()=>{
    invalidate();
    status.textContent='列の指定を変更しました。「ネットワークを表示」で再描画してください。';
  });

  function buildGraph() {
    if(mapping.hidden||!nodesTable||!edgesTable)return;
    invalidate();
    const [nodeCol,labelCol,fromCol,toCol,eaCol]=['node-id','node-label','edge-source','edge-target','edge-ea'].map(k=>Number($(k+'-col').value));
    if(fromCol===toCol||fromCol===eaCol||toCol===eaCol){
      status.textContent="EDGEの始点・終点・Eaに同じ列は指定できません。";return;
    }
    const map=new Map(),edges=[];
    const issues=new Map();
    function report(message,line){
      const problem=issues.get(message)??{count:0,lines:[]};
      problem.count++;
      if(problem.count<=5)problem.lines.push(line);
      issues.set(message,problem);
    }
    for(const row of nodesTable.data){
      const raw=row.cells[nodeCol]||"",id=idKey(raw);
      if(!id){report('NODEのID欠落',row.line);continue;}
      if(map.has(id)){report('NODEの重複ID。先頭行を採用',row.line);continue;}
      map.set(id,{id,label:row.cells[labelCol]||raw,line:row.line});
    }
    if(!map.size){status.textContent="ノードIDを読み取れませんでした。列の対応を選び直してください。";return;}
    let missing=0,minEa=Infinity,maxEa=-Infinity;
    for(const row of edgesTable.data){
      const a=idKey(row.cells[fromCol]||""),b=idKey(row.cells[toCol]||"");
      if(!a||!b){report('EDGEの端点欠落で除外',row.line);continue;}
      for(const id of [a,b]){
        if(map.has(id))continue;
        missing++;
        map.set(id,{id,label:/^\d+$/.test(id)?"EQ"+id:id,missing:true});
      }
      const ea=activationEnergy(row.cells[eaCol]||"");
      if(ea!==null){minEa=Math.min(minEa,ea);maxEa=Math.max(maxEa,ea);}
      else if(eaCol>=0)report('EDGEのEa不明',row.line);
      edges.push({a,b,ea,line:row.line});
    }
    const nodes=[...map.values()];
    nodes.forEach((node,i)=>node.index=i);
    for(const edge of edges){
      edge.i=map.get(edge.a).index;
      edge.j=map.get(edge.b).index;
    }
    graph={nodes,edges,minEa,maxEa,eaSelected:eaCol>=0};
    const notes=['入力を読み込みました。'];
    for(const [message,{count,lines}] of issues)notes.push(message+' '+count+'件（'+lines.join('、')+'行目'+(count>lines.length?'ほか':'')+'）。');
    if(missing)notes.push('NODEにない端点 '+missing+'件を補いました。列の対応を確認してください。');
    status.textContent=notes.join(' ');
    drawGraph();
  }
  function makeLayout(nodeList) {
    const n=nodeList.length, pos=new Map(), cx=600,cy=400;
    if(n===1){pos.set(nodeList[0].id,{x:cx,y:cy});return pos;}
    if(n>250){
      const radius=Math.min(355,175+Math.log(n)*22);
      nodeList.forEach((node,i)=>{
        const angle=-Math.PI/2+2*Math.PI*i/n;
        pos.set(node.id,{x:cx+radius*Math.cos(angle),y:cy+radius*.88*Math.sin(angle)});
      });
      return pos;
    }
    const initialRadius=Math.min(340,90+Math.sqrt(n)*28);
    const points=nodeList.map((node,i)=>{
      const angle=-Math.PI/2+2*Math.PI*i/n;
      return {id:node.id,x:cx+initialRadius*Math.cos(angle),y:cy+initialRadius*.85*Math.sin(angle),fx:0,fy:0};
    });
    const k=Math.sqrt(420000/n);
    const {minEa,maxEa}=graph;
    for(let step=0;step<90;step++){
      for(const p of points){p.fx=0;p.fy=0;}
      for(let i=0;i<n;i++)for(let j=i+1;j<n;j++){
        const a=points[i],b=points[j],dx=a.x-b.x,dy=a.y-b.y;
        const d=Math.max(1,Math.hypot(dx,dy)),f=(k*k)/d;
        const fx=dx/d*f,fy=dy/d*f;
        a.fx+=fx;a.fy+=fy;b.fx-=fx;b.fy-=fy;
      }
      for(const edge of graph.edges){
        if(edge.i===edge.j)continue;
        const a=points[edge.i],b=points[edge.j],dx=b.x-a.x,dy=b.y-a.y;
        const d=Math.max(1,Math.hypot(dx,dy));
        const weight=Number.isFinite(edge.ea)&&Number.isFinite(maxEa-minEa)&&maxEa>minEa?1+(maxEa-edge.ea)/(maxEa-minEa):1;
        const f=(d*d/k)*weight*.7,fx=dx/d*f,fy=dy/d*f;
        a.fx+=fx;a.fy+=fy;b.fx-=fx;b.fy-=fy;
      }
      const temperature=55*(1-step/90);
      for(const p of points){
        p.fx+=(cx-p.x)*.006;p.fy+=(cy-p.y)*.006;
        const force=Math.max(1,Math.hypot(p.fx,p.fy)),move=Math.min(temperature,force);
        p.x+=p.fx/force*move;p.y+=p.fy/force*move;
        p.x=Math.max(45,Math.min(1155,p.x));p.y=Math.max(45,Math.min(755,p.y));
      }
    }
    points.forEach(p=>pos.set(p.id,{x:p.x,y:p.y}));
    return pos;
  }
  function elt(name,attrs={}) {
    const e=document.createElementNS(NS,name);
    for(const [k,v] of Object.entries(attrs))e.setAttribute(k,String(v));
    return e;
  }
  function drawGraph() {
    if(!graph)return;
    svg.replaceChildren();
    const positions=makeLayout(graph.nodes);
    const edgesGroup=elt("g",{class:"network-edges"});
    const paths=new Map();
    for(const edge of graph.edges){
      const pair=Math.min(edge.i,edge.j)+","+Math.max(edge.i,edge.j);
      if(!paths.has(pair))paths.set(pair,{count:0,index:0});
      const group=paths.get(pair);
      group.count++;
      edge.group=group;
    }
    for(const edge of graph.edges){
      const a=positions.get(edge.a),b=positions.get(edge.b);
      const group=edge.group,index=group.index++;
      const attrs={class:"network-edge",fill:"none","data-ea":edge.ea??""};
      let line;
      if(a===b){
        const r=20+index*8;
        line=elt("path",{...attrs,d:`M${a.x} ${a.y} c${-r} ${-r*1.8} ${r} ${-r*1.8} 0 0`});
      }else if(group.count===1){
        line=elt("line",{...attrs,x1:a.x,y1:a.y,x2:b.x,y2:b.y});
      }else{
        // Keep parallel TS paths distinct even if the endpoints are reversed.
        const dx=b.x-a.x,dy=b.y-a.y;
        const offset=(index-(group.count-1)/2)*24*(edge.a<edge.b?1:-1)/Math.max(1,Math.hypot(dx,dy));
        const x=(a.x+b.x)/2-dy*offset,y=(a.y+b.y)/2+dx*offset;
        line=elt("path",{...attrs,d:`M${a.x} ${a.y} Q${x} ${y} ${b.x} ${b.y}`});
      }
      const title=elt("title");
      title.textContent=`EDGE ${edge.line}行目 · ID ${edge.a} ↔ ${edge.b} · Ea ${edge.ea??"不明"}`;
      line.append(title);edgesGroup.append(line);
    }
    svg.append(edgesGroup);
    const nodeGroup=elt("g",{class:"network-nodes"});
    const radius=graph.nodes.length>800?2.4:graph.nodes.length>250?3.2:graph.nodes.length>80?4:6;
    graph.nodes.forEach(node=>{
      const p=positions.get(node.id);
      const g=elt("g",{class:"network-node",transform:"translate("+p.x+" "+p.y+")",tabindex:"0",role:"img","aria-label":node.label});
      const c=elt("circle",node.missing?{r:radius,style:"fill:#b45309"}:{r:radius});
      const title=elt("title");
      title.textContent=node.label+(node.missing?" (NODE表にIDなし)":"")+" · ID "+node.id;
      g.append(c,title);
      if(graph.nodes.length<=90){
        const t=elt("text",p.x>1000?{x:-radius-3,y:4,"text-anchor":"end"}:{x:radius+3,y:4});
        t.textContent=node.label.length>24?node.label.slice(0,21)+"…":node.label;
        g.append(t);
      }
      nodeGroup.append(g);
    });
    svg.append(nodeGroup);
    view.hidden=false;
    drawn=[...svg.querySelectorAll(".network-edge")];
    // Keep curved edges, loops and labels inside the SVG even near the border.
    const bounds=svg.getBBox(),x=Math.min(0,bounds.x-10),y=Math.min(0,bounds.y-10);
    graph.bounds={x,y,w:Math.max(1200,bounds.x+bounds.width+10)-x,h:Math.max(800,bounds.y+bounds.height+10)-y};
    setupEaFilter();
    fit();
  }
  function setupEaFilter() {
    const {minEa,maxEa}=graph;
    const known=Number.isFinite(minEa);
    range.min=String(known?minEa:0);
    range.max=String(known?maxEa:1);
    range.value=range.max;
    range.disabled=!known||minEa===maxEa;
    showUnknown.checked=true;
    $('unknown-label').hidden=!graph.eaSelected||!graph.edges.some(edge=>edge.ea===null);
    applyFilter();
  }

  function applyFilter() {
    if(!graph)return;
    const known=Number.isFinite(graph.minEa),limit=Number(range.value);
    output.textContent=known?String(limit):"Eaデータなし";
    // Count components while filtering. Avoid rebuilding a full adjacency list
    // and running a graph traversal on every slider input.
    const parent=new Int32Array(graph.nodes.length).fill(-1);
    function root(i){
      while(parent[i]>=0){
        if(parent[parent[i]]>=0)parent[i]=parent[parent[i]];
        i=parent[i];
      }
      return i;
    }
    let components=parent.length,visible=0,unknown=0;
    graph.edges.forEach((edge,i)=>{
      const show=edge.ea===null?showUnknown.checked:edge.ea<=limit;
      drawn[i].classList.toggle('filtered',!show);
      if(!show)return;
      visible++;
      if(edge.ea===null)unknown++;
      let a=root(edge.i),b=root(edge.j);
      if(a===b)return;
      if(parent[a]>parent[b])[a,b]=[b,a];
      parent[a]+=parent[b];parent[b]=a;
      components--;
    });
    const values=[
      "EQノード "+graph.nodes.length+" 件",
      "表示中の反応エッジ "+visible+" / "+graph.edges.length+" 件",
      "Ea不明 "+unknown+" 件",
      "連結成分 "+components
    ];
    $('stats').replaceChildren(...values.map(value=>{
      const span=document.createElement("span");
      span.textContent=value;
      return span;
    }));
  }
  function boxText({x,y,w,h}) {return [x,y,w,h].join(" ");}
  function setViewBox() {svg.setAttribute("viewBox",boxText(viewBox));}
  function fit() {if(graph){viewBox={...graph.bounds};setViewBox();}}
  document.getElementById("network-draw")?.addEventListener("click",buildGraph);
  document.getElementById("network-fit")?.addEventListener("click",fit);
  range.addEventListener("input",applyFilter);
  showUnknown.addEventListener("change",applyFilter);

  function zoom(factor,point) {
    if(!graph)return;
    const {x,y}=point??{x:viewBox.x+viewBox.w/2,y:viewBox.y+viewBox.h/2};
    const f=Math.min(5*graph.bounds.w,Math.max(12,viewBox.w*factor))/viewBox.w;
    viewBox={x:x+(viewBox.x-x)*f,y:y+(viewBox.y-y)*f,w:viewBox.w*f,h:viewBox.h*f};
    setViewBox();
  }
  $('zoom-in').addEventListener('click',()=>zoom(.75));
  $('zoom-out').addEventListener('click',()=>zoom(1/.75));
  svg.addEventListener("wheel",event=>{
    const matrix=svg.getScreenCTM();
    if(!matrix||drag||!event.deltaY||event.ctrlKey)return;
    event.preventDefault();
    const point=new DOMPoint(event.clientX,event.clientY).matrixTransform(matrix.inverse());
    zoom(event.deltaY<0?.88:1/.88,point);
  },{passive:false});
  svg.addEventListener("pointerdown",event=>{
    const matrix=svg.getScreenCTM();
    if(event.button!==0||drag||!matrix)return;
    drag={id:event.pointerId,x:event.clientX,y:event.clientY,box:{...viewBox},inverse:matrix.inverse()};
    svg.setPointerCapture(event.pointerId);
  });
  svg.addEventListener("pointermove",event=>{
    if(!drag||drag.id!==event.pointerId)return;
    // A displacement is a vector, so exclude the screen translation (w=0).
    const d=new DOMPoint(event.clientX-drag.x,event.clientY-drag.y,0,0).matrixTransform(drag.inverse);
    viewBox={...drag.box,x:drag.box.x-d.x,y:drag.box.y-d.y};setViewBox();
  });
  for(const event of ['pointerup','pointercancel','lostpointercapture']){
    svg.addEventListener(event,e=>{if(drag?.id===e.pointerId)drag=null;});
  }
  $('save-svg').addEventListener("click",()=>{
    if(!graph)return;
    const clone=svg.cloneNode(true);
    clone.removeAttribute('id');
    clone.setAttribute("width","1200");clone.setAttribute("height","800");clone.setAttribute("viewBox",boxText(graph.bounds));
    clone.querySelectorAll('.filtered').forEach(edge=>edge.remove());
    const style=elt('style');
    style.textContent='.network-edge{fill:none;stroke:#73838a;stroke-opacity:.42;stroke-width:1.4} .network-node circle{fill:#3d829a;stroke:#fff;stroke-width:1.5} .network-node text{fill:#20343d;font:11px system-ui,sans-serif}';
    clone.prepend(style);
    const blob=new Blob([new XMLSerializer().serializeToString(clone)],{type:"image/svg+xml;charset=utf-8"});
    const url=URL.createObjectURL(blob),a=document.createElement("a");
    a.href=url;a.download="grrm-reaction-network.svg";a.click();
    setTimeout(()=>URL.revokeObjectURL(url),1000);
  });
})();
