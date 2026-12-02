'use strict';

importScripts('./orbitals-data.js?v=surfaces-20261202','./molecular-surfaces.js?v=surfaces-20261202');

let source;
self.onmessage = event => {
  const {request,type,bytes,text,format,field,isovalue,polarity,atoms:geometry,mode,probe,spacing,esp}=event.data;
  try {
    if (type === 'open') {
      let contents = text;
      if (bytes) {
        const data = new Uint8Array(bytes);
        const encoding = data[0]===0xff&&data[1]===0xfe?'utf-16le':data[0]===0xfe&&data[1]===0xff?'utf-16be':'utf-8';
        try { contents = new TextDecoder(encoding,{fatal:true}).decode(data); }
        catch (error) {
          if (encoding !== 'utf-8') throw error;
          contents = new TextDecoder('shift_jis',{fatal:true}).decode(data);
        }
      }
      if (typeof contents!=='string' || !contents.length || contents.length>50*1024*1024 || /[\u0000-\u0008\u000e-\u001f]/.test(contents)) {
        throw Error('CUBEまたはテキスト形式のFCHKを指定してください。');
      }
      const data = self.MoleculeVisualizer.VolumeData;
      source = format === 'cube' ? data.parseCube(contents) : data.parseFchk(contents);
      const {title,detail,atoms,charge,multiplicity,fields,defaultField,notice}=source;
      self.postMessage({request,result:{title,detail,format:source.format,atoms,charge,multiplicity,fields,defaultField,notice}});
      return;
    }
    const {VolumeData,MolecularSurfaces}=self.MoleculeVisualizer;
    let mesh;
    if (type==='molecular') {
      mesh=MolecularSurfaces.makeSurface(geometry,mode,probe,spacing);
      if (esp) mesh=MolecularSurfaces.paintEsp(mesh,source,field);
    } else {
      if (type!=='surface'||!source) throw Error('軌道ファイルを読み込んでください。');
      mesh=VolumeData.surface(source,field,isovalue,undefined,polarity);
    }
    const buffers=[mesh.positive.buffer,mesh.negative.buffer];
    if (mesh.potential) buffers.push(mesh.potential.buffer);
    self.postMessage({request,result:mesh},buffers);
  } catch(error) {
    self.postMessage({request,error:error.message});
  }
};
