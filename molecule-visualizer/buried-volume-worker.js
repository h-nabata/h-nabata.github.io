/* Run buried-volume quadrature without blocking interaction with the viewer. */
importScripts('./buried-volume.js?v=frame-20261202');
self.onmessage = event => {
  try { self.postMessage({result: self.MoleculeVisualizer.BuriedVolume.integrate(event.data)}); }
  catch (error) { self.postMessage({error: error.message}); }
};
