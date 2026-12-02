/* Data and numerical routines for Gaussian orbital isosurfaces. */
(function (global) {
  'use strict';
  const MV = global.MoleculeVisualizer = global.MoleculeVisualizer || {};
  const BOHR = 0.529177210903;
  const MAX_ATOMS = 2000;
  const MAX_VALUES = 4_000_000;
  const MAX_TRIANGLES = 16000;
  const MAX_BASIS = 2400;
  const MAX_PRIMITIVES = 24_000;
  const MAX_GRID_WORK = 30_000_000;
  const MAX_GRID_POINTS = 300_000;
  const numeric = /^[+-]?(?:\d+\.?\d*|\.\d+)(?:[eEdD][+-]?\d+)?$/;

  function number(token) {
    if (!numeric.test(token || '')) throw Error('軌道ファイルに数値として読めない欄があります。');
    const value = Number(token.replace(/[dD]/, 'e'));
    if (!Number.isFinite(value)) throw Error('軌道ファイルに有限でない数値があります。');
    return value;
  }
  function integer(value, min, max, description) {
    if (!Number.isInteger(value) || value < min || value > max) throw Error(description);
    return value;
  }
  const columns = line => line.trim().split(/\s+/);
  const norm = vector => Math.hypot(...vector);
  const product = values => values.reduce((a,b) => a*b, 1);
  const atom = (atomicNumber, coordinates) => {
    integer(atomicNumber, 0, 118, '軌道ファイルの原子番号が範囲外です。');
    const [x,y,z] = coordinates;
    if (coordinates.length !== 3 || coordinates.some(value => !Number.isFinite(value) || Math.abs(value) > 1e5)) {
      throw Error('軌道ファイルの原子座標が範囲外です。');
    }
    return {atomicNumber,x,y,z};
  };

  function parseCube(text) {
    // Scan only the header by line. Grid values are read one at a time.
    let offset = 0;
    const line = () => {
      const end = text.indexOf('\n', offset);
      const stop = end < 0 ? text.length : end;
      const value = text.slice(offset, stop);
      offset = end < 0 ? stop : end+1;
      return value;
    };
    const title = line().trim();
    const detail = line().trim();
    const header = columns(line()).map(number);
    if (header.length < 4 || header.length > 5) throw Error('CUBEの原点と原子数の行を確認してください。');
    const count = integer(Math.abs(header[0]), 0, MAX_ATOMS, 'CUBEは最大2000原子です。');
    const axes = Array.from({length:3}, () => columns(line()).map(number));
    if (axes.some(axis => axis.length !== 4 || axis[0] === 0 || Math.sign(axis[0]) !== Math.sign(axes[0][0]))) {
      throw Error('CUBEの格子点数と単位指定を確認してください。');
    }
    const conversion = axes[0][0] > 0 ? BOHR : 1;
    const dimensions = axes.map(axis => integer(Math.abs(axis[0]), 2, MAX_VALUES, 'CUBEの各軸には2点以上の格子点が必要です。'));
    const steps = axes.map(axis => axis.slice(1).map(value => value * conversion));
    const origin = header.slice(1,4).map(value => value * conversion);
    const [a,b,c] = steps;
    const volume = a[0]*(b[1]*c[2]-b[2]*c[1])+a[1]*(b[2]*c[0]-b[0]*c[2])+a[2]*(b[0]*c[1]-b[1]*c[0]);
    if (!Number.isFinite(volume) || !(Math.abs(volume) > 1e-10 * product(steps.map(norm))) ||
        origin.some(value => Math.abs(value) > 1e5) ||
        steps.some((axis,i) => norm(axis)*(dimensions[i]-1) > 1e5)) throw Error('CUBEの格子ベクトルが不正です。');
    const atoms = Array.from({length:count}, () => {
      const data = columns(line()).map(number);
      if (data.length !== 5) throw Error('CUBE原子行の列数が一致しません。');
      return atom(data[0], data.slice(2).map(value => value * conversion));
    });
    const tokens = /\S+/g;
    tokens.lastIndex = offset;
    const next = () => tokens.exec(text)?.[0];
    let fields;
    if (header[0] < 0) {
      if (header[4] != null && header[4] !== 1) throw Error('軌道IDを含むCUBEではNVALを1または省略にしてください。');
      const fieldCount = integer(number(next()), 1, 256, 'CUBEの軌道IDの個数が範囲外です。');
      fields = Array.from({length:fieldCount}, () => {
        const id = integer(number(next()), -1000000, 1000000, 'CUBEの軌道IDが不正です。');
        return {id,name:'MO '+id};
      });
      if (new Set(fields.map(field => field.id)).size !== fieldCount) throw Error('CUBEの軌道IDが重複しています。');
    } else {
      const fieldCount = integer(header[4] ?? 1, 1, 256, 'CUBEのNVALが範囲外です。');
      fields = Array.from({length:fieldCount}, (_,i) => ({id:i+1,name:fieldCount === 1 ? '格子データ' : '格子データ '+(i+1)}));
    }
    const size = integer(product(dimensions)*fields.length, 8, MAX_VALUES, 'CUBEは全データセットで400万点まで表示できます。');
    const values = new Float32Array(size);
    const maxima = fields.map(() => 0);
    for (let i=0; i<size; i++) {
      const value = number(next());
      if (Math.abs(value) > 3e38) throw Error('CUBEの格子値が表示範囲を超えています。');
      values[i] = value;
      const field = i%fields.length;
      maxima[field] = Math.max(maxima[field], Math.abs(values[i]));
    }
    if (next() !== undefined) throw Error('CUBEの格子値の個数が見出しと一致しません。');
    for (const [index,field] of fields.entries()) {
      const maximum = maxima[index];
      field.isovalue = maximum > 0 ? Math.min(0.03, Number((maximum*0.1).toPrecision(3))) : 0.03;
    }
    return {format:'cube',title,detail,atoms,fields,defaultField:0,
      grid:{origin,steps,dimensions,values,stride:fields.length}};
  }

  const checkpointFields = new Set(['Atomic numbers','Current cartesian coordinates','Charge','Multiplicity',
    'Number of basis functions','Number of alpha electrons','Number of beta electrons',
    'Shell types','Shell to atom map','Number of primitives per shell','Primitive exponents',
    'Contraction coefficients','P(S=P) Contraction coefficients','Coordinates of each shell',
    'Alpha Orbital Energies','Beta Orbital Energies','Alpha MO coefficients','Beta MO coefficients']);

  function readCheckpoint(text) {
    const lines = text.split(/\r?\n/);
    const data = new Map();
    // Some FCHK writers put a signed number immediately after its predecessor.
    const reals = /[+-]?(?:\d+\.?\d*|\.\d+)(?:[eEdD][+-]?\d+)?/y;
    for (let i=2; i<lines.length; i++) {
      const match = lines[i].match(/^(.+?)\s+([IR])\s+(?:N=\s*(\d+)|(\S+))\s*$/);
      if (!match) continue;
      const [,label,type,count,scalar] = match;
      if (!checkpointFields.has(label)) continue;
      if (data.has(label)) throw Error('FCHKの欄が重複しています: '+label);
      if (count === undefined) {
        const value = number(scalar);
        if (type === 'I' && !Number.isInteger(value)) throw Error('FCHKの整数欄が不正です: '+label);
        data.set(label,value);
        continue;
      }
      const length = integer(Number(count),0,MAX_VALUES,'FCHKの配列が上限を超えています: '+label);
      const array = new Float64Array(length);
      let written = 0;
      while (written < length) {
        const row = lines[++i];
        if (row === undefined) throw Error('FCHKの配列が途中で終わっています: '+label);
        let cursor = 0;
        while (cursor < row.length) {
          if (/\s/.test(row[cursor])) { cursor++; continue; }
          reals.lastIndex = cursor;
          const token = reals.exec(row);
          if (!token || written >= length) throw Error('FCHKの配列が不正です: '+label);
          const value = number(token[0]);
          if (type === 'I' && !Number.isInteger(value)) throw Error('FCHKの整数配列が不正です: '+label);
          array[written++] = value;
          cursor = reals.lastIndex;
        }
      }
      data.set(label,array);
    }
    return {title:lines[0]?.trim() || '',data};
  }

  const factorial = n => {
    let value=1;
    for (let i=2; i<=n; i++) value*=i;
    return value;
  };
  const oddProduct = n => {
    let value=1;
    for (let i=2*n-1; i>1; i-=2) value*=i;
    return value;
  };
  // Cartesian order in Gaussian checkpoint files up through f.
  const cartesianPowers = [
    [[0,0,0]],
    [[1,0,0],[0,1,0],[0,0,1]],
    [[2,0,0],[0,2,0],[0,0,2],[1,1,0],[1,0,1],[0,1,1]],
    [[3,0,0],[0,3,0],[0,0,3],[1,2,0],[2,1,0],[2,0,1],[1,0,2],[0,1,2],[0,2,1],[1,1,1]]
  ];
  function cartesianTerms(l) {
    let powers = cartesianPowers[l];
    if (!powers) {
      powers = [];
      for (let x=0; x<=l; x++) for (let y=0; y<=l-x; y++) powers.push([x,y,l-x-y]);
    }
    const reference = oddProduct(l);
    return powers.map(([x,y,z]) => [[x,y,z,Math.sqrt(reference/(oddProduct(x)*oddProduct(y)*oddProduct(z)))]]);
  }

  // r^l P_l^m(z/r) cos(m phi), sin(m phi), with the Gaussian real phase:
  // m=0, +1, -1, +2, -2, ... . Normalize against the z^l Cartesian primitive.
  function sphericalTerms(l) {
    const functions = [];
    for (let m=0; m<=l; m++) {
      const real = new Map(), imaginary = new Map();
      const normalize = Math.sqrt((m ? 2 : 1)*factorial(l-m)/factorial(l+m));
      for (let k=0; k<=(l-m)/2; k++) {
        const legendre = Math.pow(-1,k)*factorial(2*l-2*k)/(Math.pow(2,l)*factorial(k)*factorial(l-k)*factorial(l-2*k-m));
        for (let j=0; j<=m; j++) {
          const sign = j%4 < 2 ? 1 : -1;
          const azimuth = sign*factorial(m)/(factorial(j)*factorial(m-j));
          const target = j%2 ? imaginary : real;
          for (let rx=0; rx<=k; rx++) for (let ry=0; ry<=k-rx; ry++) {
            const rz = k-rx-ry;
            const x=m-j+2*rx, y=j+2*ry, z=l-2*k-m+2*rz;
            const weight=normalize*legendre*azimuth*factorial(k)/(factorial(rx)*factorial(ry)*factorial(rz));
            const key=String(x)+String(y)+String(z);
            target.set(key,(target.get(key) || 0)+weight);
          }
        }
      }
      const expand = terms => [...terms].filter(([,weight]) => Math.abs(weight) > 1e-12)
        .map(([key,weight]) => [...key].map(Number).concat(weight));
      functions.push(expand(real));
      if (m) functions.push(expand(imaginary));
    }
    return functions;
  }

  function checkpointBasis(data, coordinates) {
    function array(label) {
      const values = data.get(label);
      if (!(values instanceof Float64Array) || !values.length) throw Error('FCHKの基底関数に必要な欄がありません: '+label);
      return values;
    }
    const types=array('Shell types'), counts=array('Number of primitives per shell');
    const map=array('Shell to atom map'), exponents=array('Primitive exponents'), contractions=array('Contraction coefficients');
    if (exponents.length>MAX_PRIMITIVES) throw Error('FCHKの原始Gaussian関数は24,000個までです。');
    const pContractions=data.get('P(S=P) Contraction coefficients');
    const positions=data.get('Coordinates of each shell');
    if (counts.length!==types.length || map.length!==types.length || exponents.length!==contractions.length ||
        (positions && !(positions instanceof Float64Array && positions.length===3*types.length))) {
      throw Error('FCHKのシェル情報と配列の長さが一致しません。');
    }
    if (types.includes(-1) && !(pContractions instanceof Float64Array && pContractions.length===contractions.length)) {
      throw Error('FCHKにSPシェルのP(S=P)係数がありません。');
    }
    let primitive=0, basisOffset=0;
    const shells=[];
    function append(l,pure,center,n,coefficients) {
      const terms=pure?sphericalTerms(l):cartesianTerms(l);
      const weights=new Float64Array(n);
      const localExponents=exponents.subarray(primitive,primitive+n);
      if (localExponents.length!==n || localExponents.some(value=>value<=0)) throw Error('FCHKのGaussian指数は正でなければなりません。');
      for (let i=0;i<n;i++) {
        const alpha=localExponents[i];
        weights[i]=coefficients[primitive+i]*Math.pow(2*alpha/Math.PI,.75)*Math.pow(4*alpha,l/2)/Math.sqrt(oddProduct(l));
        if (!Number.isFinite(weights[i])) throw Error('FCHKの原始関数の規格化が範囲外です。');
      }
      shells.push({center,exponents:localExponents,weights,terms,basisOffset});
      basisOffset+=terms.length;
    }
    for (let i=0;i<types.length;i++) {
      const n=integer(counts[i],1,exponents.length,'FCHKのシェルごとの原始関数数が不正です。');
      const index=integer(map[i],1,coordinates.length/3,'FCHKのシェルが参照する原子番号が不正です。')-1;
      const center=positions ? positions.subarray(3*i,3*i+3) : coordinates.subarray(3*index,3*index+3);
      const type=types[i];
      if (type===-1) {
        append(0,false,center,n,contractions);
        append(1,false,center,n,pContractions);
      } else {
        const l=integer(Math.abs(type),0,4,'FCHKはs、p、spおよびgまでのCartesian・球面調和基底に対応します。');
        append(l,type<0,center,n,contractions);
      }
      primitive+=n;
    }
    if (primitive!==exponents.length || basisOffset!==data.get('Number of basis functions') || basisOffset>MAX_BASIS) {
      throw Error('FCHKの基底関数数が一致しないか、2400関数の上限を超えています。');
    }
    return {shells,basisCount:basisOffset};
  }

  function parseFchk(text) {
    const {title,data}=readCheckpoint(text);
    const z=data.get('Atomic numbers'), coordinates=data.get('Current cartesian coordinates');
    if (!(z instanceof Float64Array && z.length>0 && z.length<=MAX_ATOMS) ||
        !(coordinates instanceof Float64Array && coordinates.length===3*z.length)) {
      throw Error('FCHKの原子番号またはCartesian座標の配列が不正です。');
    }
    const atoms=Array.from(z,(element,i)=>atom(element,Array.from(coordinates.subarray(3*i,3*i+3),value=>value*BOHR)));
    const source={format:'fchk',title,atoms,charge:data.get('Charge'),multiplicity:data.get('Multiplicity'),fields:[],defaultField:0};
    if (!data.has('Alpha MO coefficients')) {
      source.notice='このFCHKに分子軌道係数がありません。座標のみ読み込みました。';
      return source;
    }
    try {
      const {shells,basisCount}=checkpointBasis(data,coordinates);
      const unrestricted=data.has('Beta MO coefficients');
      const fields=[];
      const moArrays=[];
      for (const spin of unrestricted ? ['Alpha','Beta'] : ['Alpha']) {
        const coefficients=data.get(spin+' MO coefficients'), energies=data.get(spin+' Orbital Energies');
        const occupied=data.get('Number of '+spin.toLowerCase()+' electrons');
        if (!(coefficients instanceof Float64Array) || !coefficients.length || coefficients.length%basisCount) {
          throw Error('FCHKの分子軌道係数数が基底関数数と一致しません。');
        }
        const count=coefficients.length/basisCount;
        if (count>basisCount || (energies && energies.length!==count) || (occupied!=null && (occupied<0 || occupied>count))) {
          throw Error('FCHKの軌道数または電子数が不正です。');
        }
        for (let i=0;i<count;i++) {
          const label=i===occupied-1?' HOMO':i===occupied?' LUMO':'';
          const designation=unrestricted?(spin==='Alpha'?'α ':'β '):'';
          fields.push({id:i+1,name:designation+'MO '+(i+1)+label,spin,index:i,energy:energies?.[i],isovalue:0.03});
          moArrays.push(coefficients.subarray(i*basisCount,(i+1)*basisCount));
        }
      }
      const highest=fields.findIndex(field=>field.name.endsWith(' HOMO'));
      Object.assign(source,{fields,defaultField:Math.max(0,highest),shells,moArrays});
    } catch (error) {
      source.notice=error.message+' 座標のみ読み込みました。';
    }
    return source;
  }

  function orbitalEvaluator(source,index) {
    const coefficients=source.moArrays?.[index];
    if (!coefficients) throw Error('表示する分子軌道を選んでください。');
    const groups=[];
    for (const shell of source.shells) {
      const combined=new Map();
      for (let i=0;i<shell.terms.length;i++) {
        const coefficient=coefficients[shell.basisOffset+i];
        if (coefficient===0) continue;
        for (const [x,y,z,weight] of shell.terms[i]) {
          const key=String(x)+String(y)+String(z);
          combined.set(key,(combined.get(key)||0)+coefficient*weight);
        }
      }
      const terms=[...combined].filter(([,weight])=>weight!==0).map(([key,weight])=>[...key].map(Number).concat(weight));
      if (terms.length) groups.push({...shell,terms});
    }
    const axes=[new Float64Array(5),new Float64Array(5),new Float64Array(5)];
    for (const powers of axes) powers[0]=1;
    function evaluate(x,y,z) {
      let value=0;
      for (const g of groups) {
        const dx=x-g.center[0], dy=y-g.center[1], dz=z-g.center[2];
        const r2=dx*dx+dy*dy+dz*dz;
        let radial=0;
        for (let i=0;i<g.exponents.length;i++) {
          const exponent=g.exponents[i]*r2;
          if (exponent<44) radial+=g.weights[i]*Math.exp(-exponent);
        }
        if (!radial) continue;
        axes[0][1]=dx; axes[1][1]=dy; axes[2][1]=dz;
        for (const powers of axes) for (let i=2;i<=4;i++) powers[i]=powers[i-1]*powers[1];
        let angular=0;
        for (const [a,b,c,w] of g.terms) angular+=w*axes[0][a]*axes[1][b]*axes[2][c];
        value+=angular*radial;
      }
      return value;
    }
    return {evaluate,work:groups.reduce((sum,g)=>sum+g.exponents.length+g.terms.length,0)};
  }

  function orbitalGrid(source,evaluator,spacing,padding) {
    const {evaluate,work}=evaluator;
    const edges=['x','y','z'].map(axis=>{
      const values=source.atoms.map(a=>a[axis]);
      return [Math.min(...values)-padding,Math.max(...values)+padding];
    });
    const lengths=edges.map(([min,max])=>max-min);
    const target=Math.max(512,Math.min(MAX_GRID_POINTS,Math.floor(MAX_GRID_WORK/Math.max(1,work))));
    let actual=spacing;
    let dimensions=lengths.map(length=>Math.ceil(length/actual)+1);
    while (product(dimensions)>target || Math.max(...dimensions)>192) {
      actual*=1.2;
      dimensions=lengths.map(length=>Math.ceil(length/actual)+1);
    }
    const origin=edges.map(edge=>edge[0]);
    const steps=lengths.map((length,i)=>[0,1,2].map(axis=>axis===i?length/(dimensions[i]-1):0));
    const values=new Float32Array(product(dimensions));
    const [nx,ny,nz]=dimensions;
    let i=0;
    for (let x=0;x<nx;x++) for (let y=0;y<ny;y++) for (let z=0;z<nz;z++) {
      const value=evaluate((origin[0]+x*steps[0][0])/BOHR,(origin[1]+y*steps[1][1])/BOHR,(origin[2]+z*steps[2][2])/BOHR);
      if (!Number.isFinite(value) || Math.abs(value)>3e38) throw Error('FCHKから有限の軌道格子を計算できませんでした。');
      values[i++]=value;
    }
    return {origin,steps,dimensions,values,stride:1,coarsened:actual>spacing};
  }

  const corners=[[0,0,0],[1,0,0],[0,1,0],[1,1,0],[0,0,1],[1,0,1],[0,1,1],[1,1,1]];
  const tetrahedra=[[0,1,3,7],[0,3,2,7],[0,2,6,7],[0,6,4,7],[0,4,5,7],[0,5,1,7]];
  function march(grid,channel,isovalue,interval,limit,polarity='both') {
    const {origin,steps,dimensions,values,stride}=grid;
    const [nx,ny,nz]=dimensions;
    const positive=[],negative=[];
    const indices=new Int32Array(8), points=new Float64Array(8);
    const [u,v,w]=steps;
    function triangulate(x,y,z,dx,dy,dz,threshold,sign,result) {
      function cross(a,b) {
        const ratio=(threshold-points[a]*sign)/((points[b]-points[a])*sign);
        const ga=corners[a], gb=corners[b];
        return [x+dx*(ga[0]+ratio*(gb[0]-ga[0])),
          y+dy*(ga[1]+ratio*(gb[1]-ga[1])),
          z+dz*(ga[2]+ratio*(gb[2]-ga[2]))];
      }
      function world(p) {
        return [origin[0]+p[0]*u[0]+p[1]*v[0]+p[2]*w[0],
          origin[1]+p[0]*u[1]+p[1]*v[1]+p[2]*w[1],
          origin[2]+p[0]*u[2]+p[1]*v[2]+p[2]*w[2]];
      }
      function emit(a,b,c,inside,outside) {
        const A=world(a), B=world(b), C=world(c);
        const U=B.map((value,i)=>value-A[i]), V=C.map((value,i)=>value-A[i]);
        const normal=[U[1]*V[2]-U[2]*V[1],U[2]*V[0]-U[0]*V[2],U[0]*V[1]-U[1]*V[0]];
        if (normal[0]===0&&normal[1]===0&&normal[2]===0) return;
        const g=corners[inside], h=corners[outside];
        const projection=normal.reduce((sum,value,i)=>sum+value*((h[0]-g[0])*dx*u[i]+(h[1]-g[1])*dy*v[i]+(h[2]-g[2])*dz*w[i]),0);
        if (projection>=0) result.push(...A,...B,...C);
        else result.push(...A,...C,...B);
      }
      for (const tet of tetrahedra) {
        const inside=[],outside=[];
        for (const k of tet) (points[k]*sign>=threshold ? inside : outside).push(k);
        if (inside.length===1) {
          const [a]=inside, [b,c,d]=outside;
          emit(cross(a,b),cross(a,c),cross(a,d),a,b);
        } else if (inside.length===3) {
          const [a,b,c]=inside,[d]=outside;
          emit(cross(a,d),cross(b,d),cross(c,d),a,d);
        } else if (inside.length===2) {
          const [a,b]=inside,[c,d]=outside;
          const p=cross(a,c),q=cross(a,d),r=cross(b,c),s=cross(b,d);
          emit(p,q,r,a,c);
          emit(q,s,r,a,c);
        }
      }
    }
    for (let x=0;x<nx-1;x+=interval) for (let y=0;y<ny-1;y+=interval) for (let z=0;z<nz-1;z+=interval) {
      const dx=Math.min(nx-1-x,interval),dy=Math.min(ny-1-y,interval),dz=Math.min(nz-1-z,interval);
      const a=(x*ny+y)*nz+z, b=dx*ny*nz,c=dy*nz;
      indices[0]=a; indices[1]=a+b; indices[2]=a+c; indices[3]=a+b+c;
      indices[4]=a+dz; indices[5]=a+b+dz; indices[6]=a+c+dz; indices[7]=a+b+c+dz;
      let min=Infinity,max=-Infinity;
      for (let i=0;i<8;i++) {
        const value=values[indices[i]*stride+channel];
        points[i]=value;
        if (value<min) min=value;
        if (value>max) max=value;
      }
      if (polarity!=='negative' && min<isovalue && max>=isovalue) triangulate(x,y,z,dx,dy,dz,isovalue,1,positive);
      if (polarity!=='positive' && min<=-isovalue && max>-isovalue) triangulate(x,y,z,dx,dy,dz,isovalue,-1,negative);
      if (positive.length+negative.length>limit*9) return null;
    }
    return {positive:new Float32Array(positive),negative:new Float32Array(negative)};
  }

  function touchesGridBoundary(grid,channel,isovalue,polarity) {
    const [nx,ny,nz]=grid.dimensions;
    const {stride,values}=grid;
    const outside=(x,y,z)=>{
      const value=values[((x*ny+y)*nz+z)*stride+channel];
      return (polarity!=='negative'&&value>=isovalue)||(polarity!=='positive'&&value<=-isovalue);
    };
    for (let y=0;y<ny;y++) for (let z=0;z<nz;z++) if (outside(0,y,z)||outside(nx-1,y,z)) return true;
    for (let x=0;x<nx;x++) for (let z=0;z<nz;z++) if (outside(x,0,z)||outside(x,ny-1,z)) return true;
    for (let x=0;x<nx;x++) for (let y=0;y<ny;y++) if (outside(x,y,0)||outside(x,y,nz-1)) return true;
    return false;
  }

  function surface(source,fieldIndex,isovalue,spacing=0.23,polarity='both') {
    integer(fieldIndex,0,source.fields.length-1,'表示する軌道または格子データを選んでください。');
    if (!(isovalue>0 && Number.isFinite(isovalue))) throw Error('等値面の絶対値を正の有限値で指定してください。');
    if (!(spacing>=0.1 && spacing<=1)) throw Error('格子間隔は0.1〜1 Åで指定してください。');
    if (!['both','positive','negative'].includes(polarity)) throw Error('表示する等値面の符号を選んでください。');
    const isCube=source.format==='cube';
    const channel=isCube?fieldIndex:0;
    let grid;
    let touchesBounds;
    if (isCube) {
      grid=source.grid;
      touchesBounds=touchesGridBoundary(grid,channel,isovalue,polarity);
    } else {
      const evaluator=orbitalEvaluator(source,fieldIndex);
      for (let padding=2.25; ; padding*=1.5) {
        grid=orbitalGrid(source,evaluator,spacing,padding);
        touchesBounds=touchesGridBoundary(grid,channel,isovalue,polarity);
        if (!touchesBounds || padding>=7.5) break;
      }
    }
    let interval=1;
    let mesh;
    while (!mesh) mesh=march(grid,channel,isovalue,interval++,MAX_TRIANGLES,polarity);
    return {...mesh,coarsened:interval>2||Boolean(grid.coarsened),touchesBounds};
  }

  MV.VolumeData={parseCube,parseFchk,surface,orbitalEvaluator,march,BOHR,MAX_TRIANGLES};
})(typeof window === 'undefined' ? self : window);
