(function (global) {
  "use strict";

  const MV = global.MoleculeVisualizer = global.MoleculeVisualizer || {};
  const Model = MV.Model;

  function History(limit) {
    this.undoStack = [];
    this.redoStack = [];
    this.limit = limit || 80;
  }

  History.prototype.push = function (label, state, refit=false) {
    this.undoStack.push({
      label: label || "edit",
      refit,
      state: Model.cloneEditableState(state)
    });
    if (this.undoStack.length > this.limit) this.undoStack.shift();
    this.redoStack = [];
  };

  History.prototype.undo = function (currentState) {
    if (this.undoStack.length === 0) return null;
    const previous=this.undoStack.at(-1),restored=Model.cloneEditableState(previous.state);
    this.redoStack.push({label:previous.label,refit:previous.refit,state:Model.cloneEditableState(currentState)});
    this.undoStack.pop();
    return restored;
  };

  History.prototype.redo = function (currentState) {
    if (this.redoStack.length === 0) return null;
    const next=this.redoStack.at(-1),restored=Model.cloneEditableState(next.state);
    this.undoStack.push({label:next.label,refit:next.refit,state:Model.cloneEditableState(currentState)});
    this.redoStack.pop();
    return restored;
  };

  History.prototype.clear = function () {
    this.undoStack = [];
    this.redoStack = [];
  };

  MV.History = History;
})(window);

