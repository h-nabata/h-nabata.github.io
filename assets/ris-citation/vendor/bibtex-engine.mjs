/* Citation.js 0.9.0 BibTeX grammar/value/mapping modules. MIT.
 * Bundled with only pure Grammar/Translator helpers; no I/O plugins.
 * See bibtex-SOURCES.json and bibtex-LICENSES.txt. */
var __create = Object.create;
var __defProp = Object.defineProperty;
var __getOwnPropDesc = Object.getOwnPropertyDescriptor;
var __getOwnPropNames = Object.getOwnPropertyNames;
var __getProtoOf = Object.getPrototypeOf;
var __hasOwnProp = Object.prototype.hasOwnProperty;
var __commonJS = (cb, mod) => function __require() {
  return mod || (0, cb[__getOwnPropNames(cb)[0]])((mod = { exports: {} }).exports, mod), mod.exports;
};
var __export = (target, all) => {
  for (var name2 in all)
    __defProp(target, name2, { get: all[name2], enumerable: true });
};
var __copyProps = (to, from, except, desc) => {
  if (from && typeof from === "object" || typeof from === "function") {
    for (let key of __getOwnPropNames(from))
      if (!__hasOwnProp.call(to, key) && key !== except)
        __defProp(to, key, { get: () => from[key], enumerable: !(desc = __getOwnPropDesc(from, key)) || desc.enumerable });
  }
  return to;
};
var __toESM = (mod, isNodeMode, target) => (target = mod != null ? __create(__getProtoOf(mod)) : {}, __copyProps(
  // If the importer is in node compatibility mode or this is not an ESM
  // file that has been converted to a CommonJS file using a Babel-
  // compatible transform (i.e. "__esModule" has not been set), then set
  // "default" to the CommonJS "module.exports" for node compatibility.
  isNodeMode || !mod || !mod.__esModule ? __defProp(target, "default", { value: mod, enumerable: true }) : target,
  mod
));

// node_modules/moo/moo.js
var require_moo = __commonJS({
  "node_modules/moo/moo.js"(exports, module) {
    (function(root, factory) {
      if (typeof define === "function" && define.amd) {
        define([], factory);
      } else if (typeof module === "object" && module.exports) {
        module.exports = factory();
      } else {
        root.moo = factory();
      }
    })(exports, function() {
      "use strict";
      var hasOwnProperty = Object.prototype.hasOwnProperty;
      var toString = Object.prototype.toString;
      var hasSticky = typeof new RegExp().sticky === "boolean";
      function isRegExp(o) {
        return o && toString.call(o) === "[object RegExp]";
      }
      function isObject(o) {
        return o && typeof o === "object" && !isRegExp(o) && !Array.isArray(o);
      }
      function reEscape(s) {
        return s.replace(/[-\/\\^$*+?.()|[\]{}]/g, function(x) {
          if (x === "-") return "\\x2d";
          return "\\" + x;
        });
      }
      function reGroups(s) {
        var re = new RegExp("|" + s);
        return re.exec("").length - 1;
      }
      function reCapture(s) {
        return "(" + s + ")";
      }
      function reUnion(regexps) {
        if (!regexps.length) return "(?!)";
        var source = regexps.map(function(s) {
          return "(?:" + s + ")";
        }).join("|");
        return "(?:" + source + ")";
      }
      function regexpOrLiteral(obj) {
        if (typeof obj === "string") {
          return "(?:" + reEscape(obj) + ")";
        } else if (isRegExp(obj)) {
          if (obj.ignoreCase) throw new Error("RegExp /i flag not allowed");
          if (obj.global) throw new Error("RegExp /g flag is implied");
          if (obj.sticky) throw new Error("RegExp /y flag is implied");
          if (obj.multiline) throw new Error("RegExp /m flag is implied");
          return obj.source;
        } else {
          throw new Error("Not a pattern: " + obj);
        }
      }
      function pad(s, length) {
        if (s.length > length) {
          return s;
        }
        return Array(length - s.length + 1).join(" ") + s;
      }
      function lastNLines(string, numLines) {
        var position = string.length;
        var lineBreaks = 0;
        while (true) {
          var idx = string.lastIndexOf("\n", position - 1);
          if (idx === -1) {
            break;
          } else {
            lineBreaks++;
          }
          position = idx;
          if (lineBreaks === numLines) {
            break;
          }
          if (position === 0) {
            break;
          }
        }
        var startPosition = lineBreaks < numLines ? 0 : position + 1;
        return string.substring(startPosition).split("\n");
      }
      function objectToRules(object) {
        var keys = Object.getOwnPropertyNames(object);
        var result = [];
        for (var i = 0; i < keys.length; i++) {
          var key = keys[i];
          var thing = object[key];
          var rules = [].concat(thing);
          if (key === "include") {
            for (var j = 0; j < rules.length; j++) {
              result.push({ include: rules[j] });
            }
            continue;
          }
          var match = [];
          rules.forEach(function(rule) {
            if (isObject(rule)) {
              if (match.length) result.push(ruleOptions(key, match));
              result.push(ruleOptions(key, rule));
              match = [];
            } else {
              match.push(rule);
            }
          });
          if (match.length) result.push(ruleOptions(key, match));
        }
        return result;
      }
      function arrayToRules(array) {
        var result = [];
        for (var i = 0; i < array.length; i++) {
          var obj = array[i];
          if (obj.include) {
            var include = [].concat(obj.include);
            for (var j = 0; j < include.length; j++) {
              result.push({ include: include[j] });
            }
            continue;
          }
          if (!obj.type) {
            throw new Error("Rule has no type: " + JSON.stringify(obj));
          }
          result.push(ruleOptions(obj.type, obj));
        }
        return result;
      }
      function ruleOptions(type, obj) {
        if (!isObject(obj)) {
          obj = { match: obj };
        }
        if (obj.include) {
          throw new Error("Matching rules cannot also include states");
        }
        var options = {
          defaultType: type,
          lineBreaks: !!obj.error || !!obj.fallback,
          pop: false,
          next: null,
          push: null,
          error: false,
          fallback: false,
          value: null,
          type: null,
          shouldThrow: false
        };
        for (var key in obj) {
          if (hasOwnProperty.call(obj, key)) {
            options[key] = obj[key];
          }
        }
        if (typeof options.type === "string" && type !== options.type) {
          throw new Error("Type transform cannot be a string (type '" + options.type + "' for token '" + type + "')");
        }
        var match = options.match;
        options.match = Array.isArray(match) ? match : match ? [match] : [];
        options.match.sort(function(a, b) {
          return isRegExp(a) && isRegExp(b) ? 0 : isRegExp(b) ? -1 : isRegExp(a) ? 1 : b.length - a.length;
        });
        return options;
      }
      function toRules(spec) {
        return Array.isArray(spec) ? arrayToRules(spec) : objectToRules(spec);
      }
      var defaultErrorRule = ruleOptions("error", { lineBreaks: true, shouldThrow: true });
      function compileRules(rules, hasStates) {
        var errorRule = null;
        var fast = /* @__PURE__ */ Object.create(null);
        var fastAllowed = true;
        var unicodeFlag = null;
        var groups = [];
        var parts = [];
        for (var i = 0; i < rules.length; i++) {
          if (rules[i].fallback) {
            fastAllowed = false;
          }
        }
        for (var i = 0; i < rules.length; i++) {
          var options = rules[i];
          if (options.include) {
            throw new Error("Inheritance is not allowed in stateless lexers");
          }
          if (options.error || options.fallback) {
            if (errorRule) {
              if (!options.fallback === !errorRule.fallback) {
                throw new Error("Multiple " + (options.fallback ? "fallback" : "error") + " rules not allowed (for token '" + options.defaultType + "')");
              } else {
                throw new Error("fallback and error are mutually exclusive (for token '" + options.defaultType + "')");
              }
            }
            errorRule = options;
          }
          var match = options.match.slice();
          if (fastAllowed) {
            while (match.length && typeof match[0] === "string" && match[0].length === 1) {
              var word = match.shift();
              fast[word.charCodeAt(0)] = options;
            }
          }
          if (options.pop || options.push || options.next) {
            if (!hasStates) {
              throw new Error("State-switching options are not allowed in stateless lexers (for token '" + options.defaultType + "')");
            }
            if (options.fallback) {
              throw new Error("State-switching options are not allowed on fallback tokens (for token '" + options.defaultType + "')");
            }
          }
          if (match.length === 0) {
            continue;
          }
          fastAllowed = false;
          groups.push(options);
          for (var j = 0; j < match.length; j++) {
            var obj = match[j];
            if (!isRegExp(obj)) {
              continue;
            }
            if (unicodeFlag === null) {
              unicodeFlag = obj.unicode;
            } else if (unicodeFlag !== obj.unicode && options.fallback === false) {
              throw new Error("If one rule is /u then all must be");
            }
          }
          var pat = reUnion(match.map(regexpOrLiteral));
          var regexp = new RegExp(pat);
          if (regexp.test("")) {
            throw new Error("RegExp matches empty string: " + regexp);
          }
          var groupCount = reGroups(pat);
          if (groupCount > 0) {
            throw new Error("RegExp has capture groups: " + regexp + "\nUse (?: \u2026 ) instead");
          }
          if (!options.lineBreaks && regexp.test("\n")) {
            throw new Error("Rule should declare lineBreaks: " + regexp);
          }
          parts.push(reCapture(pat));
        }
        var fallbackRule = errorRule && errorRule.fallback;
        var flags = hasSticky && !fallbackRule ? "ym" : "gm";
        var suffix = hasSticky || fallbackRule ? "" : "|";
        if (unicodeFlag === true) flags += "u";
        var combined = new RegExp(reUnion(parts) + suffix, flags);
        return { regexp: combined, groups, fast, error: errorRule || defaultErrorRule };
      }
      function compile(rules) {
        var result = compileRules(toRules(rules));
        return new Lexer({ start: result }, "start");
      }
      function checkStateGroup(g, name2, map) {
        var state = g && (g.push || g.next);
        if (state && !map[state]) {
          throw new Error("Missing state '" + state + "' (in token '" + g.defaultType + "' of state '" + name2 + "')");
        }
        if (g && g.pop && +g.pop !== 1) {
          throw new Error("pop must be 1 (in token '" + g.defaultType + "' of state '" + name2 + "')");
        }
      }
      function compileStates(states, start) {
        var all = states.$all ? toRules(states.$all) : [];
        delete states.$all;
        var keys = Object.getOwnPropertyNames(states);
        if (!start) start = keys[0];
        var ruleMap = /* @__PURE__ */ Object.create(null);
        for (var i = 0; i < keys.length; i++) {
          var key = keys[i];
          ruleMap[key] = toRules(states[key]).concat(all);
        }
        for (var i = 0; i < keys.length; i++) {
          var key = keys[i];
          var rules = ruleMap[key];
          var included = /* @__PURE__ */ Object.create(null);
          for (var j = 0; j < rules.length; j++) {
            var rule = rules[j];
            if (!rule.include) continue;
            var splice = [j, 1];
            if (rule.include !== key && !included[rule.include]) {
              included[rule.include] = true;
              var newRules = ruleMap[rule.include];
              if (!newRules) {
                throw new Error("Cannot include nonexistent state '" + rule.include + "' (in state '" + key + "')");
              }
              for (var k = 0; k < newRules.length; k++) {
                var newRule = newRules[k];
                if (rules.indexOf(newRule) !== -1) continue;
                splice.push(newRule);
              }
            }
            rules.splice.apply(rules, splice);
            j--;
          }
        }
        var map = /* @__PURE__ */ Object.create(null);
        for (var i = 0; i < keys.length; i++) {
          var key = keys[i];
          map[key] = compileRules(ruleMap[key], true);
        }
        for (var i = 0; i < keys.length; i++) {
          var name2 = keys[i];
          var state = map[name2];
          var groups = state.groups;
          for (var j = 0; j < groups.length; j++) {
            checkStateGroup(groups[j], name2, map);
          }
          var fastKeys = Object.getOwnPropertyNames(state.fast);
          for (var j = 0; j < fastKeys.length; j++) {
            checkStateGroup(state.fast[fastKeys[j]], name2, map);
          }
        }
        return new Lexer(map, start);
      }
      function keywordTransform(map) {
        var isMap = typeof Map !== "undefined";
        var reverseMap = isMap ? /* @__PURE__ */ new Map() : /* @__PURE__ */ Object.create(null);
        var types = Object.getOwnPropertyNames(map);
        for (var i = 0; i < types.length; i++) {
          var tokenType = types[i];
          var item = map[tokenType];
          var keywordList = Array.isArray(item) ? item : [item];
          keywordList.forEach(function(keyword) {
            if (typeof keyword !== "string") {
              throw new Error("keyword must be string (in keyword '" + tokenType + "')");
            }
            if (isMap) {
              reverseMap.set(keyword, tokenType);
            } else {
              reverseMap[keyword] = tokenType;
            }
          });
        }
        return function(k) {
          return isMap ? reverseMap.get(k) : reverseMap[k];
        };
      }
      var Lexer = function(states, state) {
        this.startState = state;
        this.states = states;
        this.buffer = "";
        this.stack = [];
        this.reset();
      };
      Lexer.prototype.reset = function(data, info) {
        this.buffer = data || "";
        this.index = 0;
        this.line = info ? info.line : 1;
        this.col = info ? info.col : 1;
        this.queuedToken = info ? info.queuedToken : null;
        this.queuedText = info ? info.queuedText : "";
        this.queuedThrow = info ? info.queuedThrow : null;
        this.setState(info ? info.state : this.startState);
        this.stack = info && info.stack ? info.stack.slice() : [];
        return this;
      };
      Lexer.prototype.save = function() {
        return {
          line: this.line,
          col: this.col,
          state: this.state,
          stack: this.stack.slice(),
          queuedToken: this.queuedToken,
          queuedText: this.queuedText,
          queuedThrow: this.queuedThrow
        };
      };
      Lexer.prototype.setState = function(state) {
        if (!state || this.state === state) return;
        this.state = state;
        var info = this.states[state];
        this.groups = info.groups;
        this.error = info.error;
        this.re = info.regexp;
        this.fast = info.fast;
      };
      Lexer.prototype.popState = function() {
        this.setState(this.stack.pop());
      };
      Lexer.prototype.pushState = function(state) {
        this.stack.push(this.state);
        this.setState(state);
      };
      var eat = hasSticky ? function(re, buffer) {
        return re.exec(buffer);
      } : function(re, buffer) {
        var match = re.exec(buffer);
        if (match[0].length === 0) {
          return null;
        }
        return match;
      };
      Lexer.prototype._getGroup = function(match) {
        var groupCount = this.groups.length;
        for (var i = 0; i < groupCount; i++) {
          if (match[i + 1] !== void 0) {
            return this.groups[i];
          }
        }
        throw new Error("Cannot find token type for matched text");
      };
      function tokenToString() {
        return this.value;
      }
      Lexer.prototype.next = function() {
        var index = this.index;
        if (this.queuedGroup) {
          var token = this._token(this.queuedGroup, this.queuedText, index);
          this.queuedGroup = null;
          this.queuedText = "";
          return token;
        }
        var buffer = this.buffer;
        if (index === buffer.length) {
          return;
        }
        var group = this.fast[buffer.charCodeAt(index)];
        if (group) {
          return this._token(group, buffer.charAt(index), index);
        }
        var re = this.re;
        re.lastIndex = index;
        var match = eat(re, buffer);
        var error = this.error;
        if (match == null) {
          return this._token(error, buffer.slice(index, buffer.length), index);
        }
        var group = this._getGroup(match);
        var text2 = match[0];
        if (error.fallback && match.index !== index) {
          this.queuedGroup = group;
          this.queuedText = text2;
          return this._token(error, buffer.slice(index, match.index), index);
        }
        return this._token(group, text2, index);
      };
      Lexer.prototype._token = function(group, text2, offset) {
        var lineBreaks = 0;
        if (group.lineBreaks) {
          var matchNL = /\n/g;
          var nl = 1;
          if (text2 === "\n") {
            lineBreaks = 1;
          } else {
            while (matchNL.exec(text2)) {
              lineBreaks++;
              nl = matchNL.lastIndex;
            }
          }
        }
        var token = {
          type: typeof group.type === "function" && group.type(text2) || group.defaultType,
          value: typeof group.value === "function" ? group.value(text2) : text2,
          text: text2,
          toString: tokenToString,
          offset,
          lineBreaks,
          line: this.line,
          col: this.col
        };
        var size = text2.length;
        this.index += size;
        this.line += lineBreaks;
        if (lineBreaks !== 0) {
          this.col = size - nl + 1;
        } else {
          this.col += size;
        }
        if (group.shouldThrow) {
          var err = new Error(this.formatError(token, "invalid syntax"));
          throw err;
        }
        if (group.pop) this.popState();
        else if (group.push) this.pushState(group.push);
        else if (group.next) this.setState(group.next);
        return token;
      };
      if (typeof Symbol !== "undefined" && Symbol.iterator) {
        var LexerIterator = function(lexer3) {
          this.lexer = lexer3;
        };
        LexerIterator.prototype.next = function() {
          var token = this.lexer.next();
          return { value: token, done: !token };
        };
        LexerIterator.prototype[Symbol.iterator] = function() {
          return this;
        };
        Lexer.prototype[Symbol.iterator] = function() {
          return new LexerIterator(this);
        };
      }
      Lexer.prototype.formatError = function(token, message) {
        if (token == null) {
          var text2 = this.buffer.slice(this.index);
          var token = {
            text: text2,
            offset: this.index,
            lineBreaks: text2.indexOf("\n") === -1 ? 0 : 1,
            line: this.line,
            col: this.col
          };
        }
        var numLinesAround = 2;
        var firstDisplayedLine = Math.max(token.line - numLinesAround, 1);
        var lastDisplayedLine = token.line + numLinesAround;
        var lastLineDigits = String(lastDisplayedLine).length;
        var displayedLines = lastNLines(
          this.buffer,
          this.line - token.line + numLinesAround + 1
        ).slice(0, 5);
        var errorLines = [];
        errorLines.push(message + " at line " + token.line + " col " + token.col + ":");
        errorLines.push("");
        for (var i = 0; i < displayedLines.length; i++) {
          var line = displayedLines[i];
          var lineNo = firstDisplayedLine + i;
          errorLines.push(pad(String(lineNo), lastLineDigits) + "  " + line);
          if (lineNo === token.line) {
            errorLines.push(pad("", lastLineDigits + token.col + 1) + "^");
          }
        }
        return errorLines.join("\n");
      };
      Lexer.prototype.clone = function() {
        return new Lexer(this.states, this.state);
      };
      Lexer.prototype.has = function(tokenType) {
        return true;
      };
      return {
        compile,
        states: compileStates,
        error: Object.freeze({ error: true }),
        fallback: Object.freeze({ fallback: true }),
        keywords: keywordTransform
      };
    });
  }
});

// node_modules/@citation-js/date/lib/input.js
var require_input = __commonJS({
  "node_modules/@citation-js/date/lib/input.js"(exports) {
    "use strict";
    Object.defineProperty(exports, "__esModule", {
      value: true
    });
    exports.default = void 0;
    function _slicedToArray(arr, i) {
      return _arrayWithHoles(arr) || _iterableToArrayLimit(arr, i) || _unsupportedIterableToArray(arr, i) || _nonIterableRest();
    }
    function _nonIterableRest() {
      throw new TypeError("Invalid attempt to destructure non-iterable instance.\nIn order to be iterable, non-array objects must have a [Symbol.iterator]() method.");
    }
    function _unsupportedIterableToArray(o, minLen) {
      if (!o) return;
      if (typeof o === "string") return _arrayLikeToArray(o, minLen);
      var n = Object.prototype.toString.call(o).slice(8, -1);
      if (n === "Object" && o.constructor) n = o.constructor.name;
      if (n === "Map" || n === "Set") return Array.from(o);
      if (n === "Arguments" || /^(?:Ui|I)nt(?:8|16|32)(?:Clamped)?Array$/.test(n)) return _arrayLikeToArray(o, minLen);
    }
    function _arrayLikeToArray(arr, len) {
      if (len == null || len > arr.length) len = arr.length;
      for (var i = 0, arr2 = new Array(len); i < len; i++) arr2[i] = arr[i];
      return arr2;
    }
    function _iterableToArrayLimit(arr, i) {
      var _i = arr == null ? null : typeof Symbol !== "undefined" && arr[Symbol.iterator] || arr["@@iterator"];
      if (_i == null) return;
      var _arr = [];
      var _n = true;
      var _d = false;
      var _s, _e;
      try {
        for (_i = _i.call(arr); !(_n = (_s = _i.next()).done); _n = true) {
          _arr.push(_s.value);
          if (i && _arr.length === i) break;
        }
      } catch (err) {
        _d = true;
        _e = err;
      } finally {
        try {
          if (!_n && _i["return"] != null) _i["return"]();
        } finally {
          if (_d) throw _e;
        }
      }
      return _arr;
    }
    function _arrayWithHoles(arr) {
      if (Array.isArray(arr)) return arr;
    }
    var monthMap = {
      jan: 1,
      feb: 2,
      mar: 3,
      apr: 4,
      may: 5,
      jun: 6,
      jul: 7,
      aug: 8,
      sep: 9,
      oct: 10,
      nov: 11,
      dec: 12
    };
    var dateRangeDelimiters = / (?:to|[-/]) | ?(?:--|[–—]) ?/;
    var dateRangePattern = /^(\d{4}-\d{2}-\d{2})\/(\d{4}-\d{2}-\d{2})$/;
    function getMonth(monthName) {
      return monthMap[monthName.toLowerCase().slice(0, 3)];
    }
    function parseEpoch(date) {
      const epoch = new Date(date);
      if (typeof date === "number" && !isNaN(epoch.valueOf())) {
        return [epoch.getFullYear(), epoch.getMonth() + 1, epoch.getDate()];
      } else {
        return null;
      }
    }
    var parseIso8601 = function parseIso86012(date) {
      const pattern = /^(\d{4}|[-+]\d{6,})-(\d{2})(?:-(\d{2}))?/;
      if (typeof date !== "string" || !pattern.test(date)) {
        return null;
      }
      const _date$match = date.match(pattern), _date$match2 = _slicedToArray(_date$match, 4), year = _date$match2[1], month = _date$match2[2], day = _date$match2[3];
      if (!+month) {
        return [year];
      } else if (!+day) {
        return [year, month];
      } else {
        return [year, month, day];
      }
    };
    var parseRfc2822 = function parseRfc28222(date) {
      const pattern = /^(?:[a-z]{3},\s*)?(\d{1,2}) ([a-z]{3}) (\d{4,})/i;
      if (typeof date !== "string" || !pattern.test(date)) {
        return null;
      }
      let _date$match3 = date.match(pattern), _date$match4 = _slicedToArray(_date$match3, 4), day = _date$match4[1], month = _date$match4[2], year = _date$match4[3];
      month = getMonth(month);
      if (!month) {
        return null;
      }
      return [year, month, day];
    };
    function parseAmericanDay(date) {
      const pattern = /^(\d{1,2})\/(\d{1,2})\/(\d{2}(?:\d{2})?)/;
      if (typeof date !== "string" || !pattern.test(date)) {
        return null;
      }
      const _date$match5 = date.match(pattern), _date$match6 = _slicedToArray(_date$match5, 4), month = _date$match6[1], day = _date$match6[2], year = _date$match6[3];
      const check = new Date(year, month, day);
      if (check.getMonth() === parseInt(month)) {
        return [year, month, day];
      } else {
        return null;
      }
    }
    function parseDay(date) {
      const pattern = /^(\d{1,2})[ .\-/](\d{1,2}|[a-z]{3,10})[ .\-/](-?\d+)/i;
      const reversePattern = /^(-?\d+)[ .\-/](\d{1,2}|[a-z]{3,10})[ .\-/](\d{1,2})/i;
      let year;
      let month;
      let day;
      if (typeof date !== "string") {
        return null;
      } else if (pattern.test(date)) {
        var _date$match7 = date.match(pattern);
        var _date$match8 = _slicedToArray(_date$match7, 4);
        day = _date$match8[1];
        month = _date$match8[2];
        year = _date$match8[3];
      } else if (reversePattern.test(date)) {
        var _date$match9 = date.match(reversePattern);
        var _date$match10 = _slicedToArray(_date$match9, 4);
        year = _date$match10[1];
        month = _date$match10[2];
        day = _date$match10[3];
      } else {
        return null;
      }
      if (getMonth(month)) {
        month = getMonth(month);
      } else if (isNaN(month)) {
        return null;
      }
      return [year, month, day];
    }
    function parseMonth2(date) {
      const pattern = /^([a-z]{3,10}|-?\d+)[^\w-]+([a-z]{3,10}|-?\d+)$/i;
      if (typeof date === "string" && pattern.test(date)) {
        const values = date.match(pattern).slice(1, 3);
        let month;
        if (getMonth(values[1])) {
          month = getMonth(values.pop());
        } else if (getMonth(values[0])) {
          month = getMonth(values.shift());
        } else if (values.some(isNaN) || values.every((value) => +value < 0)) {
          return null;
        } else if (+values[0] < 0) {
          month = values.pop();
        } else if (+values[0] > +values[1] && +values[1] > 0) {
          month = values.pop();
        } else {
          month = values.shift();
        }
        const year = values.pop();
        return [year, month];
      } else {
        return null;
      }
    }
    function parseYear(date) {
      if (typeof date !== "string") {
        return null;
      }
      const adBc = date.match(/^(\d+) ?(a\.?d\.?|b\.?c\.?)$/i);
      if (adBc) {
        const _adBc$slice = adBc.slice(1), _adBc$slice2 = _slicedToArray(_adBc$slice, 2), date2 = _adBc$slice2[0], suffix = _adBc$slice2[1];
        return [date2 * (suffix.toLowerCase()[0] === "a" ? 1 : -1)];
      } else if (/^-?\d+$/.test(date)) {
        return [date];
      } else {
        return null;
      }
    }
    function parseDateParts(value) {
      const dateParts = parseEpoch(value) || parseIso8601(value) || parseRfc2822(value) || parseAmericanDay(value) || parseDay(value) || parseMonth2(value) || parseYear(value);
      return dateParts && dateParts.map((string) => parseInt(string));
    }
    function splitDateRange(range) {
      if (dateRangePattern.test(range)) {
        return range.match(dateRangePattern).slice(1, 3);
      } else {
        return range.split(dateRangeDelimiters);
      }
    }
    function parseDate2(rangeStart, rangeEnd) {
      const range = [];
      const rangeStartAsRange = typeof rangeStart === "string" && splitDateRange(rangeStart);
      if (rangeEnd) {
        range.push(rangeStart, rangeEnd);
      } else if (rangeStartAsRange && rangeStartAsRange.length === 2) {
        range.push(...rangeStartAsRange);
      } else {
        range.push(rangeStart);
      }
      const dateParts = range.map(parseDateParts);
      if (dateParts.filter(Boolean).length === range.length) {
        return {
          "date-parts": dateParts
        };
      } else {
        return {
          raw: rangeEnd ? range.join("/") : rangeStart
        };
      }
    }
    var _default = parseDate2;
    exports.default = _default;
  }
});

// node_modules/@citation-js/date/lib/output.js
var require_output = __commonJS({
  "node_modules/@citation-js/date/lib/output.js"(exports) {
    "use strict";
    Object.defineProperty(exports, "__esModule", {
      value: true
    });
    exports.default = void 0;
    function padStart(str, len, chr) {
      if (str.length >= len) {
        return str;
      }
      while (str.length < len) {
        str = chr + str;
      }
      return str.slice(-len);
    }
    var getDate = function getDate2(date, delimiter = "-") {
      if (!date["date-parts"]) {
        return date.raw;
      }
      const dateParts = date["date-parts"][0].map((part) => part.toString());
      switch (dateParts.length) {
        case 3:
          dateParts[2] = padStart(dateParts[2], 2, "0");
        case 2:
          dateParts[1] = padStart(dateParts[1], 2, "0");
        case 1:
          dateParts[0] = padStart(dateParts[0], 4, "0");
          break;
      }
      return dateParts.join(delimiter);
    };
    var _default = getDate;
    exports.default = _default;
  }
});

// node_modules/@citation-js/date/lib/index.js
var require_lib = __commonJS({
  "node_modules/@citation-js/date/lib/index.js"(exports) {
    "use strict";
    Object.defineProperty(exports, "__esModule", {
      value: true
    });
    Object.defineProperty(exports, "format", {
      enumerable: true,
      get: function get() {
        return _output.default;
      }
    });
    Object.defineProperty(exports, "parse", {
      enumerable: true,
      get: function get() {
        return _input.default;
      }
    });
    var _input = _interopRequireDefault(require_input());
    var _output = _interopRequireDefault(require_output());
    function _interopRequireDefault(obj) {
      return obj && obj.__esModule ? obj : { default: obj };
    }
  }
});

// node_modules/@citation-js/core/lib-mjs/util/deepCopy.js
function deepCopy(value, seen = /* @__PURE__ */ new Set()) {
  if (typeof value !== "object" || value === null || value.constructor !== Object && value.constructor !== Array) {
    return value;
  }
  if (seen.has(value)) {
    throw new TypeError("Recursively copying circular structure");
  }
  seen.add(value);
  let copy;
  if (value.constructor === Array) {
    copy = value.map((value2) => deepCopy(value2, seen));
  } else {
    const object = {};
    for (const key in value) {
      object[key] = deepCopy(value[key], seen);
    }
    copy = object;
  }
  seen.delete(value);
  return copy;
}

// node_modules/@citation-js/core/lib-mjs/util/grammar.js
var Grammar = class {
  constructor(rules, state) {
    this.rules = rules;
    this.defaultState = state;
    this.mainRule = Object.keys(rules)[0];
    this.log = [];
  }
  parse(iterator, mainRule) {
    this.lexer = iterator;
    this.token = this.lexer.next();
    this.state = deepCopy(this.defaultState);
    this.log = [];
    return this.consumeRule(mainRule || this.mainRule);
  }
  matchEndOfFile() {
    return !this.token;
  }
  matchToken(type) {
    return this.token && type === this.token.type;
  }
  consumeToken(type, optional) {
    const token = this.token;
    if (!type || token && token.type === type) {
      this.token = this.lexer.next();
      return token;
    } else if (optional) {
      return void 0;
    } else {
      const got = token ? `"${token.type}"` : "EOF";
      const error = new SyntaxError(this.lexer.formatError(token, `expected "${type}", got ${got}`));
      error.message += ` (${this.log.join("->")})`;
      throw error;
    }
  }
  consumeRule(rule) {
    this.log.push(rule);
    const result = this.rules[rule].call(this);
    this.log.pop();
    return result;
  }
};

// node_modules/@citation-js/core/lib-mjs/util/translator.js
function createConditionEval(condition) {
  return function conditionEval(input) {
    if (typeof condition === "boolean") {
      return condition;
    }
    return Object.keys(condition).every((prop) => {
      const value = condition[prop];
      if (value === true) {
        return prop in input;
      } else if (value === false) {
        return !(prop in input);
      } else if (typeof value === "function") {
        return value(input[prop]);
      } else if (Array.isArray(value)) {
        return value.includes(input[prop]);
      } else {
        return input[prop] === value;
      }
    });
  };
}
function parsePropStatement(prop, toSource) {
  let inputProp;
  let outputProp;
  let convert;
  let condition;
  if (typeof prop === "string") {
    inputProp = outputProp = prop;
  } else if (prop) {
    inputProp = toSource ? prop.target : prop.source;
    outputProp = toSource ? prop.source : prop.target;
    if (prop.convert) {
      convert = toSource ? prop.convert.toSource : prop.convert.toTarget;
    }
    if (prop.when) {
      condition = toSource ? prop.when.target : prop.when.source;
      if (condition != null) {
        condition = createConditionEval(condition);
      }
    }
  } else {
    return null;
  }
  inputProp = [].concat(inputProp).filter(Boolean);
  outputProp = [].concat(outputProp).filter(Boolean);
  return {
    inputProp,
    outputProp,
    convert,
    condition
  };
}
function createConverter(props, toSource) {
  toSource = toSource === Translator.CONVERT_TO_SOURCE;
  props = props.map((prop) => parsePropStatement(prop, toSource)).filter(Boolean);
  return function converter(input) {
    const output = {};
    for (const {
      inputProp,
      outputProp,
      convert,
      condition
    } of props) {
      if (outputProp.length === 0) {
        continue;
      } else if (condition && !condition(input)) {
        continue;
      } else if (inputProp.length !== 0 && inputProp.every((prop) => !(prop in input))) {
        continue;
      }
      let outputData = inputProp.map((prop) => input[prop]);
      if (convert) {
        try {
          const converted = convert.apply(input, outputData);
          outputData = outputProp.length === 1 ? [converted] : converted;
        } catch (cause) {
          throw new Error(`Failed to convert ${inputProp} to ${outputProp}`, {
            cause
          });
        }
      }
      outputProp.forEach((prop, index) => {
        const value = outputData[index];
        if (value !== void 0) {
          output[prop] = value;
        }
      });
    }
    return output;
  };
}
var Translator = class _Translator {
  constructor(props) {
    this.convertToSource = createConverter(props, _Translator.CONVERT_TO_SOURCE);
    this.convertToTarget = createConverter(props, _Translator.CONVERT_TO_TARGET);
  }
};
Translator.CONVERT_TO_SOURCE = Symbol("convert to source");
Translator.CONVERT_TO_TARGET = Symbol("convert to target");

// bibtex-core-shim.mjs
var util = { Grammar, Translator };
var warnings = [];
var logger = { warn(...parts) {
  warnings.push(parts.map(String).join(" "));
} };
function takeWarnings() {
  return warnings.splice(0);
}

// node_modules/@citation-js/plugin-bibtex/lib-mjs/input/file.js
var import_moo = __toESM(require_moo());

// node_modules/@citation-js/plugin-bibtex/lib-mjs/mapping/biblatexTypes.json
var biblatexTypes_default = {
  source: {
    article: "article-journal",
    book: "book",
    mvbook: "book",
    inbook: "chapter",
    bookinbook: "book",
    booklet: "book",
    collection: "book",
    mvcollection: "book",
    incollection: "chapter",
    dataset: "dataset",
    manual: "report",
    misc: "document",
    online: "webpage",
    patent: "patent",
    periodical: "periodical",
    proceedings: "book",
    mvproceedings: "book",
    inproceedings: "paper-conference",
    reference: "book",
    mvreference: "book",
    inreference: "entry",
    report: "report",
    software: "software",
    thesis: "thesis",
    unpublished: "manuscript",
    artwork: "graphic",
    audio: "song",
    image: "figure",
    jurisdiction: "legal_case",
    legislation: "legislation",
    legal: "treaty",
    letter: "personal_communication",
    movie: "motion_picture",
    music: "musical_score",
    performance: "performance",
    review: "review",
    standard: "standard",
    video: "motion_picture",
    conference: "paper-conference",
    electronic: "webpage",
    mastersthesis: "thesis",
    phdthesis: "thesis",
    techreport: "report",
    www: "webpage"
  },
  target: {
    article: "article",
    "article-journal": "article",
    "article-magazine": "article",
    "article-newspaper": "article",
    bill: "legislation",
    book: "book",
    broadcast: "audio",
    chapter: "inbook",
    classic: "unpublished",
    collection: "misc",
    dataset: "dataset",
    document: "misc",
    entry: "inreference",
    "entry-dictionary": "inreference",
    "entry-encyclopedia": "inreference",
    event: "misc",
    figure: "artwork",
    graphic: "artwork",
    hearing: "legal",
    interview: "audio",
    legal_case: "jurisdiction",
    legislation: "legislation",
    manuscript: "unpublished",
    motion_picture: "movie",
    musical_score: "music",
    "paper-conference": "inproceedings",
    patent: "patent",
    performance: "performance",
    periodical: "periodical",
    personal_communication: "letter",
    post: "online",
    "post-weblog": "online",
    regulation: "legal",
    report: "report",
    review: "review",
    "review-book": "review",
    software: "software",
    song: "music",
    speech: "audio",
    standard: "standard",
    thesis: "thesis",
    treaty: "legal",
    webpage: "online"
  }
};

// node_modules/@citation-js/plugin-bibtex/lib-mjs/mapping/bibtexTypes.json
var bibtexTypes_default = {
  source: {
    article: "article-journal",
    book: "book",
    booklet: "book",
    conference: "paper-conference",
    inbook: "chapter",
    incollection: "chapter",
    inproceedings: "paper-conference",
    manual: "report",
    mastersthesis: "thesis",
    misc: "document",
    phdthesis: "thesis",
    proceedings: "book",
    techreport: "report",
    unpublished: "manuscript"
  },
  target: {
    article: "article",
    "article-journal": "article",
    "article-magazine": "article",
    "article-newspaper": "article",
    book: "book",
    chapter: "inbook",
    manuscript: "unpublished",
    "paper-conference": "inproceedings",
    report: "techreport",
    review: "article",
    "review-book": "article"
  }
};

// node_modules/@citation-js/plugin-bibtex/lib-mjs/input/constants.js
var constants_exports = {};
__export(constants_exports, {
  argumentCommands: () => argumentCommands,
  commands: () => commands,
  defaultStrings: () => defaultStrings,
  diacritics: () => diacritics,
  fieldTypes: () => fieldTypes,
  formatting: () => formatting,
  formattingCommands: () => formattingCommands,
  formattingEnvs: () => formattingEnvs,
  ligaturePattern: () => ligaturePattern,
  ligatures: () => ligatures,
  mathCommands: () => mathCommands,
  mathScriptFormatting: () => mathScriptFormatting,
  mathScripts: () => mathScripts,
  required: () => required,
  sentenceCaseLanguages: () => sentenceCaseLanguages
});

// node_modules/@citation-js/plugin-bibtex/lib-mjs/input/required.json
var required_default = {
  biblatex: {
    article: [
      "author",
      "title",
      "journaltitle",
      [
        "year",
        "date"
      ]
    ],
    book: [
      "author",
      "title",
      [
        "year",
        "date"
      ]
    ],
    mvbook: [
      "author",
      "title",
      [
        "year",
        "date"
      ]
    ],
    inbook: [
      "author",
      "title",
      "booktitle",
      [
        "year",
        "date"
      ]
    ],
    booklet: [
      [
        "author",
        "editor"
      ],
      "title",
      [
        "year",
        "date"
      ]
    ],
    collection: [
      "editor",
      "title",
      [
        "year",
        "date"
      ]
    ],
    mvcollection: [
      "editor",
      "title",
      [
        "year",
        "date"
      ]
    ],
    incollection: [
      "author",
      "title",
      "booktitle",
      [
        "year",
        "date"
      ]
    ],
    dataset: [
      [
        "author",
        "editor"
      ],
      "title",
      [
        "year",
        "date"
      ]
    ],
    online: [
      [
        "author",
        "editor"
      ],
      "title",
      [
        "year",
        "date"
      ],
      [
        "doi",
        "eprint",
        "url"
      ]
    ],
    patent: [
      "author",
      "title",
      "number",
      [
        "year",
        "date"
      ]
    ],
    periodical: [
      "editor",
      "title",
      [
        "year",
        "date"
      ]
    ],
    proceedings: [
      "title",
      [
        "year",
        "date"
      ]
    ],
    mvproceedings: [
      "title",
      [
        "year",
        "date"
      ]
    ],
    inproceedings: [
      "author",
      "title",
      "booktitle",
      [
        "year",
        "date"
      ]
    ],
    report: [
      "author",
      "title",
      "type",
      "institution",
      [
        "year",
        "date"
      ]
    ],
    thesis: [
      "author",
      "title",
      "type",
      "institution",
      [
        "year",
        "date"
      ]
    ],
    unpublished: [
      "author",
      "title",
      [
        "year",
        "date"
      ]
    ],
    conference: [
      "author",
      "title",
      "booktitle",
      [
        "year",
        "date"
      ]
    ],
    electronic: [
      [
        "author",
        "editor"
      ],
      "title",
      [
        "year",
        "date"
      ],
      [
        "doi",
        "eprint",
        "url"
      ]
    ],
    mastersthesis: [
      "author",
      "title",
      "institution",
      [
        "year",
        "date"
      ]
    ],
    phdthesis: [
      "author",
      "title",
      "institution",
      [
        "year",
        "date"
      ]
    ],
    techreport: [
      "author",
      "title",
      "institution",
      [
        "year",
        "date"
      ]
    ],
    www: [
      [
        "author",
        "editor"
      ],
      "title",
      [
        "year",
        "date"
      ],
      [
        "doi",
        "eprint",
        "url"
      ]
    ]
  },
  bibtex: {
    article: [
      "author",
      "title",
      "journal",
      "year"
    ],
    book: [
      [
        "author",
        "editor"
      ],
      "title",
      "publisher",
      "year"
    ],
    booklet: [
      "title"
    ],
    inbook: [
      [
        "author",
        "editor"
      ],
      "title",
      [
        "chapter",
        "pages"
      ],
      "publisher",
      "year"
    ],
    incollection: [
      "author",
      "title",
      "booktitle",
      "publisher",
      "year"
    ],
    inproceedings: [
      "author",
      "title",
      "booktitle",
      "year"
    ],
    mastersthesis: [
      "author",
      "title",
      "school",
      "year"
    ],
    phdthesis: [
      "author",
      "title",
      "school",
      "year"
    ],
    proceedings: [
      "title",
      "year"
    ],
    techreport: [
      "author",
      "title",
      "institution",
      "year"
    ],
    unpublished: [
      "author",
      "title",
      "note"
    ]
  }
};

// node_modules/@citation-js/plugin-bibtex/lib-mjs/input/fieldTypes.json
var fieldTypes_default = {
  abstract: ["field", "literal"],
  addendum: ["field", "literal"],
  afterword: ["list", "name"],
  annotation: ["field", "literal"],
  annotator: ["list", "name"],
  author: ["list", "name"],
  authortype: ["field", "key"],
  bookauthor: ["list", "name"],
  bookpagination: ["field", "key"],
  booksubtitle: ["field", "literal"],
  booktitle: ["field", "title"],
  booktitleaddon: ["field", "literal"],
  chapter: ["field", "literal"],
  commentator: ["list", "name"],
  date: ["field", "date"],
  doi: ["field", "verbatim"],
  edition: ["field", "literal"],
  editor: ["list", "name"],
  editora: ["list", "name"],
  editorb: ["list", "name"],
  editorc: ["list", "name"],
  editortype: ["field", "key"],
  editoratype: ["field", "key"],
  editorbtype: ["field", "key"],
  editorctype: ["field", "key"],
  eid: ["field", "literal"],
  entrysubtype: ["field", "literal"],
  eprint: ["field", "verbatim"],
  eprintclass: ["field", "literal"],
  eprinttype: ["field", "literal"],
  eventdate: ["field", "date"],
  eventtitle: ["field", "title"],
  eventtitleaddon: ["field", "literal"],
  file: ["field", "verbatim"],
  foreword: ["list", "name"],
  holder: ["list", "name"],
  howpublished: ["field", "literal"],
  indextitle: ["field", "literal"],
  institution: ["list", "literal"],
  introduction: ["list", "name"],
  isan: ["field", "literal"],
  isbn: ["field", "literal"],
  ismn: ["field", "literal"],
  isrn: ["field", "literal"],
  issn: ["field", "literal"],
  issue: ["field", "literal"],
  issuesubtitle: ["field", "literal"],
  issuetitle: ["field", "literal"],
  iswc: ["field", "literal"],
  journalsubtitle: ["field", "literal"],
  journaltitle: ["field", "literal"],
  label: ["field", "literal"],
  language: ["list", "key"],
  library: ["field", "literal"],
  location: ["list", "literal"],
  mainsubtitle: ["field", "literal"],
  maintitle: ["field", "title"],
  maintitleaddon: ["field", "literal"],
  month: ["field", "literal"],
  nameaddon: ["field", "literal"],
  note: ["field", "literal"],
  number: ["field", "literal"],
  organization: ["list", "literal"],
  origdate: ["field", "date"],
  origlanguage: ["list", "key"],
  origlocation: ["list", "literal"],
  origpublisher: ["list", "literal"],
  origtitle: ["field", "title"],
  pages: ["field", "range"],
  pagetotal: ["field", "literal"],
  pagination: ["field", "key"],
  part: ["field", "literal"],
  publisher: ["list", "literal"],
  pubstate: ["field", "key"],
  reprinttitle: ["field", "literal"],
  series: ["field", "title"],
  shortauthor: ["list", "name"],
  shorteditor: ["list", "name"],
  shorthand: ["field", "literal"],
  shorthandintro: ["field", "literal"],
  shortjournal: ["field", "literal"],
  shortseries: ["field", "literal"],
  shorttitle: ["field", "title"],
  subtitle: ["field", "literal"],
  title: ["field", "title"],
  titleaddon: ["field", "literal"],
  translator: ["list", "name"],
  type: ["field", "title"],
  url: ["field", "uri"],
  urldate: ["field", "date"],
  venue: ["field", "literal"],
  version: ["field", "literal"],
  volume: ["field", "integer"],
  volumes: ["field", "integer"],
  year: ["field", "literal"],
  crossref: ["field", "entry key"],
  entryset: ["separated", "literal"],
  execute: ["field", "code"],
  gender: ["field", "gender"],
  langid: ["field", "identifier"],
  langidopts: ["field", "literal"],
  ids: ["separated", "entry key"],
  indexsorttitle: ["field", "literal"],
  keywords: ["separated", "literal"],
  options: ["separated", "options"],
  presort: ["field", "string"],
  related: ["separated", "literal"],
  relatedoptions: ["separated", "literal"],
  relatedtype: ["field", "identifier"],
  relatedstring: ["field", "literal"],
  sortkey: ["field", "literal"],
  sortname: ["list", "name"],
  sortshorthand: ["field", "literal"],
  sorttitle: ["field", "literal"],
  sortyear: ["field", "integer"],
  xdata: ["separated", "entry key"],
  xref: ["field", "entry key"],
  namea: ["list", "name"],
  nameb: ["list", "name"],
  namec: ["list", "name"],
  nameatype: ["field", "key"],
  namebtype: ["field", "key"],
  namectype: ["field", "key"],
  lista: ["list", "literal"],
  listb: ["list", "literal"],
  listc: ["list", "literal"],
  listd: ["list", "literal"],
  liste: ["list", "literal"],
  listf: ["list", "literal"],
  usera: ["field", "literal"],
  userb: ["field", "literal"],
  userc: ["field", "literal"],
  userd: ["field", "literal"],
  usere: ["field", "literal"],
  userf: ["field", "literal"],
  verba: ["field", "literal"],
  verbb: ["field", "literal"],
  verbc: ["field", "literal"],
  address: ["list", "literal"],
  annote: ["field", "literal"],
  archiveprefix: ["field", "literal"],
  journal: ["field", "literal"],
  key: ["field", "literal"],
  pdf: ["field", "verbatim"],
  primaryclass: ["field", "literal"],
  school: ["list", "literal"],
  numpages: ["field", "integer"],
  pmid: ["field", "literal"],
  pmcid: ["field", "literal"]
};

// node_modules/@citation-js/plugin-bibtex/lib-mjs/input/unicode.json
var unicode_default = { diacritics: { "`": "\u0300", "'": "\u0301", "^": "\u0302", "~": "\u0303", "=": "\u0304", u: "\u0306", ".": "\u0307", '"': "\u0308", r: "\u030A", H: "\u030B", v: "\u030C", b: "\u0332", d: "\u0323", c: "\u0327", k: "\u0328", t: "\u0361", textcommabelow: "\u0326" }, commands: { textquotesingle: "'", textasciigrave: "`", textquotedbl: '"', textdollar: "$", textless: "<", textgreater: ">", textbackslash: "\\", textasciicircum: "^", textunderscore: "_", textbraceleft: "{", textbar: "|", textbraceright: "}", textasciitilde: "~", textexclamdown: "\xA1", textcent: "\xA2", textsterling: "\xA3", textcurrency: "\xA4", textyen: "\xA5", textbrokenbar: "\xA6", textsection: "\xA7", textasciidieresis: "\xA8", textcopyright: "\xA9", textordfeminine: "\xAA", guillemetleft: "\xAB", guillemotleft: "\xAB", textlnot: "\xAC", textregistered: "\xAE", textasciimacron: "\xAF", textdegree: "\xB0", textpm: "\xB1", texttwosuperior: "\xB2", textthreesuperior: "\xB3", textasciiacute: "\xB4", textmu: "\xB5", textparagraph: "\xB6", textperiodcentered: "\xB7", textonesuperior: "\xB9", textordmasculine: "\xBA", guillemetright: "\xBB", guillemotright: "\xBB", textonequarter: "\xBC", textonehalf: "\xBD", textthreequarters: "\xBE", textquestiondown: "\xBF", AE: "\xC6", DH: "\xD0", texttimes: "\xD7", O: "\xD8", TH: "\xDE", ss: "\xDF", ae: "\xE6", dh: "\xF0", textdiv: "\xF7", o: "\xF8", th: "\xFE", DJ: "\u0110", dj: "\u0111", i: "\u0131", IJ: "\u0132", ij: "\u0133", L: "\u0141", l: "\u0142", NG: "\u014A", ng: "\u014B", OE: "\u0152", oe: "\u0153", textflorin: "\u0192", j: "\u0237", textasciicaron: "\u02C7", textasciibreve: "\u02D8", textacutedbl: "\u02DD", textgravedbl: "\u02F5", texttildelow: "\u02F7", textbaht: "\u0E3F", SS: "\u1E9E", textcompwordmark: "\u200C", textendash: "\u2013", textemdash: "\u2014", textbardbl: "\u2016", textquoteleft: "\u2018", textquoteright: "\u2019", quotesinglbase: "\u201A", textquotedblleft: "\u201C", textquotedblright: "\u201D", quotedblbase: "\u201E", textdagger: "\u2020", textdaggerdbl: "\u2021", textbullet: "\u2022", textellipsis: "\u2026", textperthousand: "\u2030", textpertenthousand: "\u2031", guilsinglleft: "\u2039", guilsinglright: "\u203A", textreferencemark: "\u203B", textinterrobang: "\u203D", textfractionsolidus: "\u2044", textlquill: "\u2045", textrquill: "\u2046", textdiscount: "\u2052", textcolonmonetary: "\u20A1", textlira: "\u20A4", textnaira: "\u20A6", textwon: "\u20A9", textdong: "\u20AB", texteuro: "\u20AC", textpeso: "\u20B1", textcelsius: "\u2103", textnumero: "\u2116", textcircledP: "\u2117", textrecipe: "\u211E", textservicemark: "\u2120", texttrademark: "\u2122", textohm: "\u2126", textmho: "\u2127", textestimated: "\u212E", textleftarrow: "\u2190", textuparrow: "\u2191", textrightarrow: "\u2192", textdownarrow: "\u2193", textminus: "\u2212", Hwithstroke: "\u0126", hwithstroke: "\u0127", textasteriskcentered: "\u2217", textsurd: "\u221A", textlangle: "\u2329", textrangle: "\u232A", textblank: "\u2422", textvisiblespace: "\u2423", textopenbullet: "\u25E6", textbigcircle: "\u25EF", textmusicalnote: "\u266A", textmarried: "\u26AD", textdivorced: "\u26AE", textinterrobangdown: "\u2E18", textcommabelow: null, copyright: "\xA9" }, mathCommands: { Gamma: "\u0393", Delta: "\u0394", Theta: "\u0398", Lambda: "\u039B", Xi: "\u039E", Pi: "\u03A0", Sigma: "\u03A3", Phi: "\u03A6", Psi: "\u03A8", Omega: "\u03A9", alpha: "\u03B1", beta: "\u03B2", gamma: "\u03B3", delta: "\u03B4", varepsilon: "\u03B5", zeta: "\u03B6", eta: "\u03B7", theta: "\u03B8", iota: "\u03B9", kappa: "\u03BA", lambda: "\u03BB", mu: "\u03BC", nu: "\u03BD", xi: "\u03BE", pi: "\u03C0", rho: "\u03C1", varsigma: "\u03C2", sigma: "\u03C3", tau: "\u03C4", upsilon: "\u03C5", varphi: "\u03C6", chi: "\u03C7", psi: "\u03C8", omega: "\u03C9", vartheta: "\u03D1", Upsilon: "\u03D2", phi: "\u03D5", varpi: "\u03D6", varrho: "\u03F1", epsilon: "\u03F5" } };

// node_modules/@citation-js/plugin-bibtex/lib-mjs/input/constants.js
var required = required_default;
var fieldTypes = fieldTypes_default;
var diacritics = unicode_default.diacritics;
var commands = unicode_default.commands;
var mathCommands = unicode_default.mathCommands;
var defaultStrings = {
  jan: "01",
  feb: "02",
  mar: "03",
  apr: "04",
  may: "05",
  jun: "06",
  jul: "07",
  aug: "08",
  sep: "09",
  oct: "10",
  nov: "11",
  dec: "12",
  acmcs: "ACM Computing Surveys",
  acta: "Acta Informatica",
  cacm: "Communications of the ACM",
  ibmjrd: "IBM Journal of Research and Development",
  ibmsj: "IBM Systems Journal",
  ieeese: "IEEE Transactions on Software Engineering",
  ieeetc: "IEEE Transactions on Computers",
  ieeetcad: "IEEE Transactions on Computer-Aided Design of Integrated Circuits",
  ipl: "Information Processing Letters",
  jacm: "Journal of the ACM",
  jcss: "Journal of Computer and System Sciences",
  scp: "Science of Computer Programming",
  sicomp: "SIAM Journal on Computing",
  tocs: "ACM Transactions on Computer Systems",
  tods: "ACM Transactions on Database Systems",
  tog: "ACM Transactions on Graphics",
  toms: "ACM Transactions on Mathematical Software",
  toois: "ACM Transactions on Office Information Systems",
  toplas: "ACM Transactions on Programming Languages and Systems",
  tcs: "Theoretical Computer Science"
};
var formattingEnvs = {
  it: "italics",
  itshape: "italics",
  sl: "italics",
  slshape: "italics",
  em: "italics",
  bf: "bold",
  bfseries: "bold",
  sc: "smallcaps",
  scshape: "smallcaps",
  rm: void 0,
  sf: void 0,
  tt: void 0
};
var formattingCommands = {
  textit: "italics",
  textsl: "italics",
  emph: "italics",
  mkbibitalic: "italics",
  mkbibemph: "italics",
  textbf: "bold",
  strong: "bold",
  mkbibbold: "bold",
  textsc: "smallcaps",
  textsuperscript: "superscript",
  textsubscript: "subscript",
  enquote: "quotes",
  mkbibquote: "quotes",
  textmd: void 0,
  textrm: void 0,
  textsf: void 0,
  texttt: void 0,
  textup: void 0
};
var formatting = {
  italics: ["<i>", "</i>"],
  bold: ["<b>", "</b>"],
  superscript: ["<sup>", "</sup>"],
  subscript: ["<sub>", "</sub>"],
  smallcaps: ['<span style="font-variant:small-caps;">', "</span>"],
  nocase: ['<span class="nocase">', "</span>"],
  quotes: ["\u201C", "\u201D"]
};
var argumentCommands = {
  ElsevierGlyph(glyph) {
    return String.fromCharCode(parseInt(glyph, 16));
  },
  href(url, text2) {
    return url;
  },
  url(url) {
    return url;
  }
};
var ligaturePattern = /---?|''|``|~/g;
var ligatures = {
  "--": "\u2013",
  "---": "\u2014",
  "``": "\u201C",
  "''": "\u201D",
  "~": "\xA0"
};
var mathScriptFormatting = {
  "^": "superscript",
  sp: "superscript",
  _: "subscript",
  sb: "subscript",
  mathrm: void 0
};
var mathScripts = {
  "^": {
    "0": "\u2070",
    "1": "\xB9",
    "2": "\xB2",
    "3": "\xB3",
    "4": "\u2074",
    "5": "\u2075",
    "6": "\u2076",
    "7": "\u2077",
    "8": "\u2078",
    "9": "\u2079",
    "+": "\u207A",
    "-": "\u207B",
    "=": "\u207C",
    "(": "\u207D",
    ")": "\u207E",
    "i": "\u2071",
    "n": "\u207F"
  },
  "_": {
    "0": "\u2080",
    "1": "\u2081",
    "2": "\u2082",
    "3": "\u2083",
    "4": "\u2084",
    "5": "\u2085",
    "6": "\u2086",
    "7": "\u2087",
    "8": "\u2088",
    "9": "\u2089",
    "+": "\u208A",
    "-": "\u208B",
    "=": "\u208C",
    "(": "\u208D",
    ")": "\u208E",
    "a": "\u2090",
    "e": "\u2091",
    "o": "\u2092",
    "x": "\u2093",
    "\u0259": "\u2094",
    "h": "\u2095",
    "k": "\u2096",
    "l": "\u2097",
    "m": "\u2098",
    "n": "\u2099",
    "s": "\u209A",
    "p": "\u209B",
    "t": "\u209C"
  }
};
var sentenceCaseLanguages = ["american", "british", "canadian", "english", "australian", "newzealand", "usenglish", "ukenglish", "en", "eng", "en-au", "en-bz", "en-ca", "en-cb", "en-gb", "en-ie", "en-jm", "en-nz", "en-ph", "en-tt", "en-us", "en-za", "en-zw", "anglais"];

// node_modules/@citation-js/plugin-bibtex/lib-mjs/config.js
var config_default = {
  constants: constants_exports,
  types: {
    biblatex: biblatexTypes_default,
    bibtex: bibtexTypes_default
  },
  parse: {
    biblatex: true,
    strict: false,
    sentenceCase: "never"
  },
  format: {
    useIdAsLabel: false,
    checkLabel: true,
    asciiOnly: true
  },
  biber: {
    annotationMarker: "+an",
    namedAnnotationMarker: ":"
  }
};

// node_modules/@citation-js/plugin-bibtex/lib-mjs/input/file.js
function ownKeys(e, r) {
  var t = Object.keys(e);
  if (Object.getOwnPropertySymbols) {
    var o = Object.getOwnPropertySymbols(e);
    r && (o = o.filter(function(r2) {
      return Object.getOwnPropertyDescriptor(e, r2).enumerable;
    })), t.push.apply(t, o);
  }
  return t;
}
function _objectSpread(e) {
  for (var r = 1; r < arguments.length; r++) {
    var t = null != arguments[r] ? arguments[r] : {};
    r % 2 ? ownKeys(Object(t), true).forEach(function(r2) {
      _defineProperty(e, r2, t[r2]);
    }) : Object.getOwnPropertyDescriptors ? Object.defineProperties(e, Object.getOwnPropertyDescriptors(t)) : ownKeys(Object(t)).forEach(function(r2) {
      Object.defineProperty(e, r2, Object.getOwnPropertyDescriptor(t, r2));
    });
  }
  return e;
}
function _defineProperty(e, r, t) {
  return (r = _toPropertyKey(r)) in e ? Object.defineProperty(e, r, { value: t, enumerable: true, configurable: true, writable: true }) : e[r] = t, e;
}
function _toPropertyKey(t) {
  var i = _toPrimitive(t, "string");
  return "symbol" == typeof i ? i : i + "";
}
function _toPrimitive(t, r) {
  if ("object" != typeof t || !t) return t;
  var e = t[Symbol.toPrimitive];
  if (void 0 !== e) {
    var i = e.call(t, r || "default");
    if ("object" != typeof i) return i;
    throw new TypeError("@@toPrimitive must return a primitive value.");
  }
  return ("string" === r ? String : Number)(t);
}
var identifier = /[a-zA-Z_][a-zA-Z0-9_:+-]*/;
var whitespace = {
  comment: /%.*/,
  whitespace: {
    match: /\s+/,
    lineBreaks: true
  }
};
var lexer = import_moo.default.states({
  main: {
    junk: {
      match: /@[cC][oO][mM][mM][eE][nN][tT].+|[^@]+/,
      lineBreaks: true
    },
    at: {
      match: "@",
      push: "entry"
    }
  },
  entry: _objectSpread(_objectSpread({}, whitespace), {}, {
    otherEntryType: {
      match: /[sS][tT][rR][iI][nN][gG]|[pP][rR][eE][aA][mM][bB][lL][eE]/,
      next: "otherEntryContents"
    },
    dataEntryType: {
      match: identifier,
      next: "dataEntryContents"
    }
  }),
  otherEntryContents: _objectSpread(_objectSpread({}, whitespace), {}, {
    lbrace: {
      match: /[{(]/,
      next: "fields"
    }
  }),
  dataEntryContents: _objectSpread(_objectSpread({}, whitespace), {}, {
    lbrace: {
      match: /[{(]/,
      next: "dataEntryContents"
    },
    label: /[^,\s]+/,
    comma: {
      match: ",",
      next: "fields"
    }
  }),
  fields: _objectSpread(_objectSpread({}, whitespace), {}, {
    identifier,
    number: /-?\d+/,
    hash: "#",
    equals: "=",
    comma: ",",
    quote: {
      match: '"',
      push: "quotedLiteral"
    },
    lbrace: {
      match: "{",
      push: "bracedLiteral"
    },
    rbrace: {
      match: /[})]/,
      pop: true
    }
  }),
  quotedLiteral: {
    lbrace: {
      match: "{",
      push: "bracedLiteral"
    },
    quote: {
      match: '"',
      pop: true
    },
    text: {
      match: /(?:\\[\\{]|[^{"])+/,
      lineBreaks: true
    }
  },
  bracedLiteral: {
    lbrace: {
      match: "{",
      push: "bracedLiteral"
    },
    rbrace: {
      match: "}",
      pop: true
    },
    text: {
      match: /(?:\\[\\{}]|[^{}])+/,
      lineBreaks: true
    }
  }
});
var delimiters = {
  "(": ")",
  "{": "}"
};
var bibtexGrammar = new util.Grammar({
  Main() {
    const entries = [];
    while (true) {
      while (this.matchToken("junk")) {
        this.consumeToken("junk");
      }
      if (this.matchEndOfFile()) {
        break;
      }
      entries.push(this.consumeRule("Entry"));
    }
    return entries.filter(Boolean);
  },
  _() {
    let oldToken;
    while (oldToken !== this.token) {
      oldToken = this.token;
      this.consumeToken("whitespace", true);
      this.consumeToken("comment", true);
    }
  },
  Entry() {
    this.consumeToken("at");
    this.consumeRule("_");
    const type = (this.matchToken("otherEntryType") ? this.consumeToken("otherEntryType") : this.consumeToken("dataEntryType")).value.toLowerCase();
    this.consumeRule("_");
    const openBrace = this.consumeToken("lbrace").value;
    this.consumeRule("_");
    let result;
    if (type === "string") {
      const [key, value] = this.consumeRule("Field");
      this.state.strings[key] = value;
    } else if (type === "preamble") {
      this.consumeRule("Expression");
    } else {
      const label = this.consumeToken("label").value;
      this.consumeRule("_");
      this.consumeToken("comma");
      this.consumeRule("_");
      const entryBody = this.consumeRule("EntryBody");
      result = _objectSpread({
        type,
        label
      }, entryBody);
    }
    this.consumeRule("_");
    const closeBrace = this.consumeToken("rbrace").value;
    if (closeBrace !== delimiters[openBrace]) {
      logger.warn("[plugin-bibtex]", `entry started with "${openBrace}", but ends with "${closeBrace}"`);
    }
    return result;
  },
  EntryBody() {
    const output = {
      properties: {}
    };
    while (this.matchToken("identifier")) {
      const [field, value] = this.consumeRule("Field");
      let annotationField;
      let annotationName = "default";
      if (field.endsWith(config_default.biber.annotationMarker)) {
        annotationField = field.slice(0, -config_default.biber.annotationMarker.length);
      } else if (field.includes(config_default.biber.annotationMarker + config_default.biber.namedAnnotationMarker)) {
        [annotationField, annotationName] = field.split(config_default.biber.annotationMarker + config_default.biber.namedAnnotationMarker);
      }
      if (annotationField) {
        if (!output.annotations) {
          output.annotations = {};
        }
        if (!output.annotations[annotationField]) {
          output.annotations[annotationField] = {};
        }
        output.annotations[annotationField][annotationName] = value;
      } else {
        output.properties[field] = value;
      }
      this.consumeRule("_");
      if (this.consumeToken("comma", true)) {
        this.consumeRule("_");
      } else {
        break;
      }
    }
    return output;
  },
  Field() {
    const field = this.consumeToken("identifier").value.toLowerCase();
    this.consumeRule("_");
    this.consumeToken("equals");
    this.consumeRule("_");
    const value = this.consumeRule("Expression");
    return [field, value];
  },
  Expression() {
    let output = this.consumeRule("ExpressionPart");
    this.consumeRule("_");
    while (this.matchToken("hash")) {
      this.consumeToken("hash");
      this.consumeRule("_");
      output += this.consumeRule("ExpressionPart").toString();
      this.consumeRule("_");
    }
    return output;
  },
  ExpressionPart() {
    if (this.matchToken("identifier")) {
      return this.state.strings[this.consumeToken("identifier").value.toLowerCase()] || "";
    } else if (this.matchToken("number")) {
      return parseInt(this.consumeToken("number"));
    } else if (this.matchToken("quote")) {
      return this.consumeRule("QuoteString");
    } else {
      return this.consumeRule("BracketString");
    }
  },
  QuoteString() {
    let output = "";
    this.consumeToken("quote");
    while (!this.matchToken("quote")) {
      output += this.consumeRule("Text");
    }
    this.consumeToken("quote");
    return output;
  },
  BracketString() {
    let output = "";
    this.consumeToken("lbrace");
    while (!this.matchToken("rbrace")) {
      output += this.consumeRule("Text");
    }
    this.consumeToken("rbrace");
    return output;
  },
  Text() {
    if (this.matchToken("lbrace")) {
      return `{${this.consumeRule("BracketString")}}`;
    } else {
      return this.consumeToken("text").value;
    }
  }
}, {
  strings: defaultStrings
});
function parse(text2) {
  return bibtexGrammar.parse(lexer.reset(text2));
}

// node_modules/@citation-js/plugin-bibtex/lib-mjs/input/value.js
var import_moo2 = __toESM(require_moo());

// node_modules/@citation-js/plugin-bibtex/lib-mjs/input/name.js
function getStringCase(string) {
  const a = string.toUpperCase();
  const b = string.toLowerCase();
  for (let i = 0; i < string.length; i++) {
    if (a[i] !== b[i]) {
      return a[i] === string[i];
    }
  }
  return null;
}
function formatNameParts(parts) {
  if (parts.length === 0) {
    return void 0;
  }
  let piece = "";
  while (parts.length > 1) {
    const {
      value,
      hyphenated
    } = parts.shift();
    piece += value + (hyphenated ? "-" : " ");
  }
  const output = piece + parts[0].value;
  return output[0] && output;
}
function orderNameParts(parts, orderGiven = true) {
  const given = [];
  const undecided = [];
  if (orderGiven) {
    while (parts.length > 1 && parts[0].upperCase !== false) {
      given.push(...undecided);
      undecided.length = 0;
      while (parts.length > 1 && parts[0].upperCase !== false && !parts[0].hyphenated) {
        given.push(parts.shift());
      }
      while (parts.length > 0 && parts[0].upperCase !== false && parts[0].hyphenated) {
        undecided.push(parts.shift());
      }
    }
  }
  const prefix = [];
  const family = [];
  while (parts.length > 1) {
    prefix.push(...family);
    family.length = 0;
    while (parts.length > 1 && parts[0].upperCase === false) {
      prefix.push(parts.shift());
    }
    while (parts.length > 0 && parts[0].upperCase !== false) {
      family.push(parts.shift());
    }
  }
  if (undecided.length) {
    family.unshift(...undecided);
  }
  if (parts.length) {
    family.push(parts[0]);
  }
  return [formatNameParts(given), formatNameParts(prefix), formatNameParts(family)];
}
function orderNamePieces(pieces) {
  if (pieces[0][0].label) {
    const name3 = {};
    for (const [{
      value,
      label
    }] of pieces) {
      name3[label] = value;
    }
    return name3;
  }
  const name2 = {};
  const [given, prefix, family] = orderNameParts(pieces[0], pieces.length === 1);
  if (family) {
    name2.family = family;
  }
  if (prefix) {
    name2.prefix = prefix;
  }
  if (pieces.length === 3) {
    name2.given = formatNameParts(pieces[2]);
    name2.suffix = formatNameParts(pieces[1]);
  } else if (pieces.length === 2) {
    name2.given = formatNameParts(pieces[1]);
  } else if (given) {
    name2.given = given;
  }
  return name2;
}

// node_modules/@citation-js/plugin-bibtex/lib-mjs/input/value.js
function ownKeys2(e, r) {
  var t = Object.keys(e);
  if (Object.getOwnPropertySymbols) {
    var o = Object.getOwnPropertySymbols(e);
    r && (o = o.filter(function(r2) {
      return Object.getOwnPropertyDescriptor(e, r2).enumerable;
    })), t.push.apply(t, o);
  }
  return t;
}
function _objectSpread2(e) {
  for (var r = 1; r < arguments.length; r++) {
    var t = null != arguments[r] ? arguments[r] : {};
    r % 2 ? ownKeys2(Object(t), true).forEach(function(r2) {
      _defineProperty2(e, r2, t[r2]);
    }) : Object.getOwnPropertyDescriptors ? Object.defineProperties(e, Object.getOwnPropertyDescriptors(t)) : ownKeys2(Object(t)).forEach(function(r2) {
      Object.defineProperty(e, r2, Object.getOwnPropertyDescriptor(t, r2));
    });
  }
  return e;
}
function _defineProperty2(e, r, t) {
  return (r = _toPropertyKey2(r)) in e ? Object.defineProperty(e, r, { value: t, enumerable: true, configurable: true, writable: true }) : e[r] = t, e;
}
function _toPropertyKey2(t) {
  var i = _toPrimitive2(t, "string");
  return "symbol" == typeof i ? i : i + "";
}
function _toPrimitive2(t, r) {
  if ("object" != typeof t || !t) return t;
  var e = t[Symbol.toPrimitive];
  if (void 0 !== e) {
    var i = e.call(t, r || "default");
    if ("object" != typeof i) return i;
    throw new TypeError("@@toPrimitive must return a primitive value.");
  }
  return ("string" === r ? String : Number)(t);
}
var text = {
  commandBegin: {
    match: "\\begin",
    push: "environment"
  },
  command: {
    match: /\\(?:[a-zA-Z]+|.) */,
    value: (s) => s.slice(1).trim()
  },
  lbrace: {
    match: "{",
    push: "bracedLiteral"
  },
  mathShift: {
    match: "$",
    push: "mathLiteral"
  },
  whitespace: {
    match: /[\s]+|~/,
    lineBreaks: true,
    value(token) {
      return token === "~" ? "\xA0" : " ";
    }
  }
};
var lexer2 = import_moo2.default.states({
  stringLiteral: _objectSpread2(_objectSpread2({}, text), {}, {
    text: /[^{$}\s~\\]+/
  }),
  namesLiteral: _objectSpread2(_objectSpread2({
    and: /\s+[aA][nN][dD]\s+/,
    comma: ",",
    hyphen: "-",
    equals: "="
  }, text), {}, {
    text: /[^{$}\s~\\,=-]+/
  }),
  listLiteral: _objectSpread2(_objectSpread2({
    and: /\s+and\s+/
  }, text), {}, {
    text: /[^{$}\s~\\]+/
  }),
  separatedLiteral: _objectSpread2(_objectSpread2({
    comma: ","
  }, text), {}, {
    text: /[^{$}\s~\\,]+/
  }),
  annotation: _objectSpread2(_objectSpread2({}, text), {}, {
    colon: ":",
    equals: "=",
    comma: ",",
    semicolon: ";",
    quote: '"',
    itemCount: /\d+/,
    text: /[^{$}\s~\\":;,=]+/
  }),
  bracedLiteral: _objectSpread2(_objectSpread2({}, text), {}, {
    rbrace: {
      match: "}",
      pop: true
    },
    text: /[^{$}\s~\\]+/
  }),
  mathLiteral: _objectSpread2(_objectSpread2({}, text), {}, {
    mathShift: {
      match: "$",
      pop: true
    },
    script: /[\^_]/,
    text: /[^{$}\s~\\^_]+/
  }),
  environment: _objectSpread2(_objectSpread2({
    commandEnd: {
      match: "\\end",
      pop: true
    }
  }, text), {}, {
    text: /[^{$}\s~\\]+/
  })
});
function flattenConsString(string) {
  string[0];
  return string;
}
function applyFormatting(text2, format) {
  if (format in formatting) {
    return text2 && formatting[format].join(text2);
  } else {
    return text2;
  }
}
var valueGrammar = new util.Grammar({
  String() {
    let output = "";
    while (!this.matchEndOfFile()) {
      output += this.consumeRule("Text");
    }
    return flattenConsString(output);
  },
  StringNames() {
    const list = [];
    while (true) {
      this.consumeToken("whitespace", true);
      list.push(this.consumeRule("Name"));
      this.consumeToken("whitespace", true);
      if (this.matchEndOfFile()) {
        return list;
      } else {
        this.consumeToken("and");
      }
    }
  },
  Name() {
    const pieces = [];
    while (true) {
      pieces.push(this.consumeRule("NamePiece"));
      if (this.matchEndOfFile() || this.matchToken("and")) {
        return orderNamePieces(pieces);
      } else {
        this.consumeToken("comma");
        this.consumeToken("whitespace", true);
      }
    }
  },
  NamePiece() {
    const parts = [];
    while (true) {
      const part = this.consumeRule("NameToken");
      if (part.label) {
        part.label = formatNameParts([...parts, {
          value: part.label
        }]);
        return [part];
      }
      parts.push(part);
      if (this.matchEndOfFile() || this.matchToken("and") || this.matchToken("comma")) {
        return parts;
      } else {
        while (this.matchToken("hyphen") || this.matchToken("whitespace")) {
          this.consumeToken();
        }
      }
    }
  },
  NameToken() {
    let upperCase = null;
    let value = "";
    while (true) {
      if (upperCase === null && this.matchToken("text")) {
        const text2 = this.consumeToken().value;
        value += text2;
        upperCase = getStringCase(text2);
      } else if (this.matchEndOfFile() || this.matchToken("and") || this.matchToken("comma") || this.matchToken("whitespace")) {
        return {
          value,
          upperCase
        };
      } else if (this.matchToken("hyphen")) {
        return {
          value,
          upperCase,
          hyphenated: true
        };
      } else if (this.matchToken("equals")) {
        this.consumeToken("equals");
        const text2 = this.consumeRule("NamePiece");
        if (text2[0].label) {
          value += "=" + text2[0].label;
        }
        return {
          value: formatNameParts(text2),
          label: value
        };
      } else {
        value += this.consumeRule("Text");
      }
    }
  },
  StringList() {
    const list = [];
    while (!this.matchEndOfFile()) {
      let output = "";
      while (!this.matchEndOfFile() && !this.matchToken("and")) {
        output += this.consumeRule("Text");
      }
      list.push(flattenConsString(output));
      this.consumeToken("and", true);
    }
    return list.length === 1 ? list[0] : list;
  },
  StringSeparated() {
    const list = [];
    while (!this.matchEndOfFile()) {
      let output = "";
      while (!this.matchEndOfFile() && !this.matchToken("comma")) {
        output += this.consumeRule("Text");
      }
      list.push(output.trim());
      this.consumeToken("comma", true);
      this.consumeToken("whitespace", true);
    }
    return list;
  },
  StringVerbatim() {
    let output = "";
    while (!this.matchEndOfFile()) {
      output += this.consumeToken().text;
    }
    return flattenConsString(output);
  },
  StringUri() {
    const uri = this.consumeRule("StringVerbatim");
    try {
      if (decodeURI(uri) === uri) {
        return encodeURI(uri);
      } else {
        return uri;
      }
    } catch (e) {
      return encodeURI(uri);
    }
  },
  StringTitleCase() {
    this.state.sentenceCase = true;
    let output = "";
    while (!this.matchEndOfFile()) {
      output += this.consumeRule("Text");
    }
    return flattenConsString(output);
  },
  Annotations() {
    const annotations = {};
    while (true) {
      const {
        scope,
        item,
        part,
        value
      } = this.consumeRule("Annotation");
      if (scope === "part") {
        if (!annotations.part) {
          annotations.part = [];
        }
        if (!annotations.part[item]) {
          annotations.part[item] = {};
        }
        annotations.part[item][part] = value;
      } else if (scope === "item") {
        if (!annotations.item) {
          annotations.item = [];
        }
        annotations.item[item] = value;
      } else {
        annotations.field = value;
      }
      if (this.matchEndOfFile()) {
        break;
      } else {
        this.consumeToken("semicolon");
        this.consumeRule("_");
      }
    }
    return annotations;
  },
  Annotation() {
    const annotation = {};
    if (this.matchToken("itemCount")) {
      annotation.item = parseInt(this.consumeToken("itemCount")) - 1;
      if (this.matchToken("colon")) {
        this.consumeToken("colon");
        annotation.part = this.consumeToken("text");
        annotation.scope = "part";
      } else {
        annotation.scope = "item";
      }
    } else {
      annotation.scope = "field";
    }
    this.consumeToken("equals");
    this.consumeRule("_");
    if (this.matchToken("quote")) {
      this.consumeToken("quote");
      let literal = "";
      while (!this.matchToken("quote")) {
        if (this.matchToken("itemCount") || this.matchToken("colon") || this.matchToken("comma") || this.matchToken("semicolon") || this.matchToken("equals")) {
          literal += this.token.value;
          this.token = this.lexer.next();
        } else {
          literal += this.consumeRule("Text");
        }
      }
      this.consumeToken("quote");
      annotation.value = flattenConsString(literal);
      this.consumeRule("_");
    } else {
      annotation.value = [];
      let output = "";
      while (true) {
        output += this.consumeRule("Text");
        if (this.matchToken("comma")) {
          this.consumeToken("comma");
          this.consumeRule("_");
          annotation.value.push(flattenConsString(output));
          output = "";
        } else if (this.matchEndOfFile() || this.matchToken("semicolon")) {
          annotation.value.push(flattenConsString(output));
          break;
        }
      }
    }
    return annotation;
  },
  BracketString() {
    var _this$state;
    let output = "";
    this.consumeToken("lbrace");
    const sentenceCase = this.state.sentenceCase;
    this.state.sentenceCase = sentenceCase && this.matchToken("command");
    (_this$state = this.state).partlyLowercase && (_this$state.partlyLowercase = this.state.sentenceCase);
    while (!this.matchToken("rbrace")) {
      output += this.consumeRule("Text");
    }
    const topLevel = sentenceCase && !this.state.sentenceCase;
    const protectCase = topLevel && this.state.partlyLowercase;
    this.state.sentenceCase = sentenceCase;
    this.consumeToken("rbrace");
    return protectCase ? applyFormatting(output, "nocase") : output;
  },
  MathString() {
    let output = "";
    this.consumeToken("mathShift");
    while (!this.matchToken("mathShift")) {
      if (this.matchToken("script")) {
        const script = this.consumeToken("script").value;
        const text2 = this.consumeRule("Text").split("");
        if (text2.every((char) => char in mathScripts[script])) {
          output += text2.map((char) => mathScripts[script][char]).join("");
        } else {
          const formatName = mathScriptFormatting[script];
          output += formatting[formatName].join(text2.join(""));
        }
        continue;
      }
      if (this.matchToken("command")) {
        const command = this.token.value;
        if (command in mathScriptFormatting) {
          this.consumeToken("command");
          const text2 = this.consumeRule("BracketString");
          output += applyFormatting(text2, mathScriptFormatting[command]);
          continue;
        }
      }
      output += this.consumeRule("Text");
    }
    this.consumeToken("mathShift");
    return output;
  },
  Text() {
    if (this.matchToken("lbrace")) {
      return this.consumeRule("BracketString");
    } else if (this.matchToken("mathShift")) {
      return this.consumeRule("MathString");
    } else if (this.matchToken("whitespace")) {
      return this.consumeToken("whitespace").value;
    } else if (this.matchToken("commandBegin")) {
      return this.consumeRule("EnclosedEnv");
    } else if (this.matchToken("command")) {
      return this.consumeRule("Command");
    }
    const text2 = this.consumeToken("text").value.replace(ligaturePattern, (ligature) => ligatures[ligature]);
    const afterPunctuation = this.state.afterPunctuation;
    this.state.afterPunctuation = /[?!.:]$/.test(text2);
    if (!this.state.sentenceCase) {
      var _this$state2;
      (_this$state2 = this.state).partlyLowercase || (_this$state2.partlyLowercase = text2 === text2.toLowerCase() && text2 !== text2.toUpperCase());
      return text2;
    }
    const [first, ...otherCharacters] = text2;
    const rest = otherCharacters.join("");
    const restLowerCase = rest.toLowerCase();
    if (rest !== restLowerCase) {
      return text2;
    }
    if (!afterPunctuation) {
      return text2.toLowerCase();
    }
    return first + restLowerCase;
  },
  Command() {
    const commandToken = this.consumeToken("command");
    const command = commandToken.value;
    if (command in formattingEnvs) {
      const text2 = this.consumeRule("Env");
      const format = formattingEnvs[command];
      return applyFormatting(text2, format);
    } else if (command in formattingCommands) {
      const text2 = this.consumeRule("BracketString");
      const format = formattingCommands[command];
      return applyFormatting(text2, format);
    } else if (command in commands) {
      return commands[command];
    } else if (command in mathCommands) {
      return mathCommands[command];
    } else if (command in diacritics && !this.matchEndOfFile()) {
      const text2 = this.consumeRule("Text");
      const diacritic = text2[0] + diacritics[command];
      return diacritic.normalize("NFC") + text2.slice(1);
    } else if (command in argumentCommands) {
      const func = argumentCommands[command];
      const args = [];
      let arity = func.length;
      while (arity-- > 0) {
        this.consumeToken("whitespace", true);
        args.push(this.consumeRule("BracketString"));
      }
      return func(...args);
    } else if (/^[&%$#_{}]$/.test(command)) {
      return commandToken.text.slice(1);
    } else {
      return commandToken.text;
    }
  },
  Env() {
    let output = "";
    while (!this.matchEndOfFile() && !this.matchToken("rbrace")) {
      output += this.consumeRule("Text");
    }
    return output;
  },
  EnclosedEnv() {
    this.consumeToken("commandBegin");
    const beginEnv = this.consumeRule("BracketString");
    let output = "";
    while (!this.matchToken("commandEnd")) {
      output += this.consumeRule("Text");
    }
    const end = this.consumeToken("commandEnd");
    const endEnv = this.consumeRule("BracketString");
    if (beginEnv !== endEnv) {
      throw new SyntaxError(this.lexer.formatError(end, `environment started with "${beginEnv}", ended with "${endEnv}"`));
    }
    return applyFormatting(output, formattingEnvs[beginEnv]);
  },
  _() {
    while (this.matchToken("whitespace")) {
      this.consumeToken("whitespace");
    }
  }
}, {
  sentenceCase: false,
  partlyLowercase: false,
  afterPunctuation: true
});
function singleLanguageIsEnglish(language) {
  return sentenceCaseLanguages.includes(language.toLowerCase());
}
function isEnglish(languages) {
  if (Array.isArray(languages)) {
    return languages.every(singleLanguageIsEnglish);
  }
  return singleLanguageIsEnglish(languages);
}
function getMainRule(fieldType, languages) {
  if (fieldType[1] === "name") {
    return fieldType[0] === "list" ? "StringNames" : "Name";
  }
  if (fieldType[1] === "title") {
    const option = config_default.parse.sentenceCase;
    if (option === "always" || option === "english" && isEnglish(languages)) {
      return "StringTitleCase";
    } else {
      return "String";
    }
  }
  switch (fieldType[0] === "field" ? fieldType[1] : fieldType[0]) {
    case "list":
      return "StringList";
    case "separated":
      return "StringSeparated";
    case "verbatim":
      return "StringVerbatim";
    case "uri":
      return "StringUri";
    case "title":
    case "literal":
    default:
      return "String";
  }
}
function getLexerState(fieldType) {
  if (fieldType[1] === "name") {
    return "namesLiteral";
  }
  switch (fieldType[0]) {
    case "list":
      return "listLiteral";
    case "separated":
      return "separatedLiteral";
    case "field":
    default:
      return "stringLiteral";
  }
}
function parse2(text2, field, languages = []) {
  const fieldType = fieldTypes[field] || [];
  return valueGrammar.parse(lexer2.reset(text2, {
    state: getLexerState(fieldType),
    line: 0,
    col: 0
  }), getMainRule(fieldType, languages));
}

// node_modules/@citation-js/plugin-bibtex/lib-mjs/mapping/biblatex.js
var import_date = __toESM(require_lib());

// node_modules/@citation-js/plugin-bibtex/lib-mjs/mapping/shared.js
var stopWords = /* @__PURE__ */ new Set(["the", "a", "an"]);
var unsafeChars = /(?:<\/?.*?>|[\u0020-\u002F\u003A-\u0040\u005B-\u005E\u0060\u007B-\u007F])+/g;
var unicode = /[^\u0020-\u007F]+/g;
function isLabelSafe(text2) {
  return !config_default.format.checkLabel || !text2.match(unsafeChars);
}
function formatLabelFromId(id) {
  if (id === null) {
    return "null";
  } else if (id === void 0) {
    return "undefined";
  } else if (config_default.format.checkLabel) {
    return id.toString().replace(unsafeChars, "");
  } else {
    return id.toString();
  }
}
function firstWord(text2) {
  if (!text2) {
    return "";
  } else {
    return text2.normalize("NFKD").replace(unicode, "").split(unsafeChars).find((word) => word.length && !stopWords.has(word.toLowerCase()));
  }
}
var name = new util.Translator([{
  source: "given",
  target: "given"
}, {
  source: "family",
  target: "family"
}, {
  source: "suffix",
  target: "suffix"
}, {
  source: "prefix",
  target: "non-dropping-particle"
}, {
  source: "family",
  target: "literal",
  when: {
    source: false,
    target: {
      family: false,
      given: false
    }
  }
}]);
var months = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
var TYPE = "BibTeX type";
var LABEL = "BibTeX label";
var MONTHS = {
  jan: 1,
  feb: 2,
  mar: 3,
  apr: 4,
  may: 5,
  jun: 6,
  jul: 7,
  aug: 8,
  sep: 9,
  oct: 10,
  nov: 11,
  dec: 12,
  january: 1,
  february: 2,
  march: 3,
  april: 4,
  may: 5,
  june: 6,
  july: 7,
  august: 8,
  september: 9,
  october: 10,
  november: 11,
  december: 12,
  sept: 9
};
var TYPE_KEYS = {
  bathesis: "Bachelor's thesis",
  mathesis: "Master's thesis",
  phdthesis: "PhD thesis",
  candthesis: "Candidate thesis",
  techreport: "technical report",
  resreport: "research report",
  software: "computer software",
  datacd: "data cd",
  audiocd: "audio cd",
  patent: "patent",
  patentde: "German patent",
  patenteu: "European patent",
  patentfr: "French patent",
  patentuk: "British patent",
  patentus: "U.S. patent",
  patreq: "patent request",
  patreqde: "German patent request",
  patreqeu: "European patent request",
  patreqfr: "French patent request",
  patrequk: "British patent request",
  patrequs: "U.S. patent request"
};
var STANDARD_NUMBERS_PATTERN = /(^(?:ISAN )?(?:[0-9a-f]{4}-){4}[0-9a-z](?:-(?:[0-9a-f]{4}-){2}[0-9a-z])?$)|(^(?:979-?0-?|M-?)(?:\d{9}|(?=[\d-]{11}$)\d+-\d+-\d)$)|(^ISRN .{1,36}$)|(^(?:ISWC )?T-?\d{9}-?\d$)/i;
function parseDate(date) {
  const parts = date.split("T")[0].replace(/[?~%]$/, "").split("-");
  const year = +parts[0].replace(/^Y(?=-?\d{4}\d+)/, "").replace(/X/g, "0");
  const month = +parts[1];
  const day = +parts[2];
  if (!month || month > 20) {
    return [year];
  } else if (!day) {
    return [year, month];
  } else {
    return [year, month, day];
  }
}
function parseMonth(value) {
  if (value == null) {
    return [];
  }
  if (+value) {
    return [parseInt(value, 10)];
  }
  value = value.trim().toLowerCase();
  if (value in MONTHS) {
    return [MONTHS[value]];
  }
  const parts = value.split(/\s+/);
  let month;
  let day;
  if (parts[0] in MONTHS) {
    month = MONTHS[parts[0]];
    day = parseInt(parts[1]);
  } else if (parts[1] in MONTHS) {
    month = MONTHS[parts[1]];
    day = parseInt(parts[0]);
  }
  return day ? [month, day] : month ? [month] : [];
}
function formatLabel(author, issued, suffix, title) {
  let label = "";
  if (author && author[0]) {
    label += firstWord(author[0].family || author[0].literal);
  }
  if (issued && issued["date-parts"] && issued["date-parts"][0]) {
    label += issued["date-parts"][0][0];
  }
  if (suffix) {
    label += suffix;
  } else if (title) {
    label += firstWord(title);
  }
  return label;
}
var Converters = {
  PICK: {
    toTarget(...args) {
      return args.find(Boolean);
    },
    toSource(value) {
      return [value];
    }
  },
  DATE: {
    toTarget(date) {
      const parts = date.split("/").map((part) => part && part !== ".." ? parseDate(part) : void 0);
      return isNaN(parts[0][0]) ? {
        literal: date
      } : {
        "date-parts": parts
      };
    },
    toSource(date) {
      if ("date-parts" in date) {
        return date["date-parts"].map((datePart) => datePart.map((datePart2) => datePart2.toString().padStart(2, "0")).join("-")).join("/");
      }
    }
  },
  YEAR_MONTH: {
    toTarget(year, month, day) {
      if (isNaN(+year)) {
        return {
          literal: year
        };
      } else if (!isNaN(+day) && !isNaN(+month)) {
        return {
          "date-parts": [[+year, +month, +day]]
        };
      } else {
        return {
          "date-parts": [[+year, ...parseMonth(month)]]
        };
      }
    },
    toSource(date) {
      if ("date-parts" in date) {
        const [year, month, day] = date["date-parts"][0];
        return [year.toString(), month ? day ? `${months[month - 1]} ${day}` : month : void 0];
      } else {
        return [];
      }
    }
  },
  EPRINT: {
    toTarget(id, type) {
      if (type === "pubmed") {
        return id;
      }
    },
    toSource(id) {
      return [id, "pubmed"];
    }
  },
  EVENT_TITLE: {
    toTarget(title, addon) {
      if (addon) {
        title += " (" + addon + ")";
      }
      return title;
    },
    toSource(title) {
      return title.match(/^(.+)(?: \((.+)\))?$/).slice(1, 3);
    }
  },
  HOW_PUBLISHED: {
    toTarget(howPublished) {
      if (howPublished.startsWith("http")) {
        return howPublished;
      }
    }
  },
  KEYWORDS: {
    toTarget(list) {
      return list.join(",");
    },
    toSource(list) {
      return list.split(",");
    }
  },
  LABEL: {
    toTarget(label) {
      return [label, label];
    },
    toSource(id, label, author, issued, suffix, title) {
      if (label && isLabelSafe(label)) {
        return label;
      } else if (config_default.format.useIdAsLabel) {
        return formatLabelFromId(id);
      } else {
        return formatLabel(author, issued, suffix, title) || formatLabelFromId(id);
      }
    }
  },
  NAMES: {
    toTarget(list) {
      return list.map(name.convertToTarget);
    },
    toSource(list) {
      return list.map(name.convertToSource);
    }
  },
  NAMES_ORCID: {
    toTarget(list, orcid) {
      return list.map((inputName, i) => {
        var _orcid$item;
        const outputName = name.convertToTarget(inputName);
        if (typeof (orcid === null || orcid === void 0 || (_orcid$item = orcid.item) === null || _orcid$item === void 0 ? void 0 : _orcid$item[i]) === "string") {
          outputName._orcid = orcid.item[i];
        }
        return outputName;
      });
    },
    toSource(list) {
      const names = [];
      const orcid = [];
      for (let i = 0; i < list.length; i++) {
        names.push(name.convertToSource(list[i]));
        if (list[i]._orcid) {
          orcid[i] = list[i]._orcid;
        }
      }
      return [names, orcid.length ? {
        item: orcid
      } : void 0];
    }
  },
  PAGES: {
    toTarget(pages) {
      return pages.replace(/[–—]/, "-");
    },
    toSource(pages) {
      return pages.replace("-", "--");
    }
  },
  STANDARD_NUMBERS: {
    toTarget(...args) {
      return args.find(Boolean);
    },
    toSource(number) {
      const match = number.toString().match(STANDARD_NUMBERS_PATTERN);
      return match ? match.slice(1, 5) : [];
    }
  },
  STATUS: {
    toSource(state) {
      if (/^(inpreparation|submitted|forthcoming|inpress|prepublished)$/i.test(state)) {
        return state;
      }
    }
  },
  TITLE: {
    toTarget(title, subtitle, addon) {
      if (subtitle) {
        title += ": " + subtitle;
      }
      return title;
    },
    toSource(title) {
      return [title];
    }
  }
};

// node_modules/@citation-js/plugin-bibtex/lib-mjs/mapping/biblatex.js
var nonSpec = [{
  source: "note",
  target: "accessed",
  when: {
    source: false,
    target: {
      note: false,
      addendum: false
    }
  },
  convert: {
    toSource(accessed) {
      return `[Online; accessed ${(0, import_date.format)(accessed)}]`;
    }
  }
}, {
  source: "numpages",
  target: "number-of-pages",
  when: {
    source: {
      pagetotal: false
    },
    target: false
  }
}, {
  source: "pmid",
  target: "PMID",
  when: {
    source: {
      eprinttype(type) {
        return type !== "pmid";
      },
      archiveprefix(type) {
        return type !== "pmid";
      }
    },
    target: false
  }
}, {
  source: "pmcid",
  target: "PMCID",
  when: {
    target: false
  }
}, {
  source: "s2id",
  target: "custom",
  convert: {
    toTarget(S2ID) {
      return {
        S2ID
      };
    },
    toSource({
      S2ID
    }) {
      return S2ID;
    }
  }
}];
var aliases = [{
  source: "annote",
  target: "annote",
  when: {
    source: {
      annotation: false
    },
    target: false
  }
}, {
  source: "address",
  target: "publisher-place",
  convert: Converters.PICK,
  when: {
    source: {
      location: false
    },
    target: false
  }
}, {
  source: ["eprint", "archiveprefix"],
  target: "PMID",
  convert: Converters.EPRINT,
  when: {
    source: {
      eprinttype: false
    },
    target: false
  }
}, {
  source: "journal",
  target: "container-title",
  when: {
    source: {
      maintitle: false,
      booktitle: false,
      journaltitle: false
    },
    target: false
  }
}, {
  source: "school",
  target: "publisher",
  convert: Converters.PICK,
  when: {
    source: {
      institution: false,
      organization: false,
      publisher: false
    },
    target: false
  }
}];
var biblatex_default = new util.Translator([...aliases, ...nonSpec, {
  source: "abstract",
  target: "abstract"
}, {
  source: "urldate",
  target: "accessed",
  convert: Converters.DATE
}, {
  source: "annotation",
  target: "annote"
}, {
  source: ["author", "author+an:orcid"],
  target: "author",
  convert: Converters.NAMES_ORCID
}, {
  source: "library",
  target: "call-number"
}, {
  source: "chapter",
  target: "chapter-number"
}, {
  source: "bookauthor",
  target: "container-author",
  convert: Converters.NAMES
}, {
  source: ["maintitle", "mainsubtitle", "maintitleaddon"],
  target: "container-title",
  when: {
    source: true,
    target: {
      "number-of-volumes": true
    }
  },
  convert: Converters.TITLE
}, {
  source: ["booktitle", "booksubtitle", "booktitleaddon"],
  target: "container-title",
  when: {
    source: {
      maintitle: false
    },
    target: {
      "number-of-volumes": false,
      type(type) {
        return !type || !type.startsWith("article");
      }
    }
  },
  convert: Converters.TITLE
}, {
  source: ["journaltitle", "journalsubtitle", "journaltitleaddon"],
  target: "container-title",
  when: {
    source: {
      [TYPE]: "article"
    },
    target: {
      type: ["article", "article-newspaper", "article-journal", "article-magazine"]
    }
  },
  convert: Converters.TITLE
}, {
  source: "shortjournal",
  target: "container-title-short",
  when: {
    source: {
      [TYPE]: "article"
    },
    target: {
      type: ["article", "article-newspaper", "article-journal", "article-magazine"]
    }
  }
}, {
  source: "shortjournal",
  target: "journalAbbreviation",
  when: {
    source: false,
    target: {
      "container-title-short": false
    }
  }
}, {
  source: "number",
  target: "collection-number",
  when: {
    source: {
      [TYPE]: ["book", "mvbook", "inbook", "bookinbook", "suppbook", "collection", "mvcollection", "incollection", "suppcollection", "manual", "suppperiodical", "proceedings", "mvproceedings", "refererence"]
    },
    target: {
      type: ["bill", "book", "broadcast", "chapter", "dataset", "entry", "entry-dictionary", "entry-encyclopedia", "figure", "graphic", "interview", "legislation", "legal_case", "manuscript", "map", "motion_picture", "musical_score", "pamphlet", "post", "post-weblog", "personal_communication", "review", "review-book", "song", "speech", "thesis", "treaty", "webpage"]
    }
  }
}, {
  source: "series",
  target: "collection-title"
}, {
  source: "shortseries",
  target: "collection-title-short"
}, {
  source: "doi",
  target: "DOI"
}, {
  source: "edition",
  target: "edition"
}, {
  source: "editor",
  target: "editor",
  convert: Converters.NAMES
}, {
  source: [TYPE, "entrysubtype", "type"],
  target: ["type", "genre"],
  convert: {
    toTarget(type, subtype, typeKey) {
      if (!typeKey) {
        if (type === "mastersthesis") {
          typeKey = "mathesis";
        }
        if (type === "phdthesis") {
          typeKey = "phdthesis";
        }
        if (type === "techreport") {
          typeKey = "techreport";
        }
      }
      return [biblatexTypes_default.source[type] || "document", typeKey || subtype];
    },
    toSource(type, genre) {
      const sourceType = biblatexTypes_default.target[type] || "misc";
      return genre in TYPE_KEYS ? [sourceType, void 0, genre] : [sourceType, genre];
    }
  }
}, {
  source: TYPE,
  when: {
    target: {
      type: false
    }
  },
  convert: {
    toSource() {
      return "misc";
    }
  }
}, {
  source: "eventdate",
  target: "event-date",
  convert: Converters.DATE
}, {
  source: "venue",
  target: "event-place"
}, {
  source: ["eventtitle", "eventtitleaddon"],
  target: "event-title",
  convert: Converters.EVENT_TITLE
}, {
  source: ["eventtitle", "eventtitleaddon"],
  target: "event",
  convert: Converters.EVENT_TITLE,
  when: {
    source: false,
    target: {
      "event-title": false
    }
  }
}, {
  source: LABEL,
  target: ["id", "citation-key", "author", "issued", "year-suffix", "title"],
  convert: Converters.LABEL
}, {
  source: "isbn",
  target: "ISBN"
}, {
  source: "issn",
  target: "ISSN"
}, {
  source: "issue",
  target: "issue",
  when: {
    source: {
      number: false,
      [TYPE]: ["article", "periodical"]
    },
    target: {
      issue(issue) {
        return typeof issue === "string" && !issue.match(/\d+/);
      },
      type: ["article", "article-journal", "article-newspaper", "article-magazine", "periodical"]
    }
  }
}, {
  source: "number",
  target: "issue",
  when: {
    source: {
      [TYPE]: ["article", "periodical", "inproceedings"]
    },
    target: {
      issue(issue) {
        return issue && (typeof issue === "number" || issue.match(/\d+/));
      },
      type: ["article", "article-journal", "article-newspaper", "article-magazine", "paper-conference", "periodical"]
    }
  }
}, {
  source: "date",
  target: "issued",
  convert: Converters.DATE
}, {
  source: ["year", "month", "day"],
  target: "issued",
  convert: Converters.YEAR_MONTH,
  when: {
    source: {
      date: false
    },
    target: false
  }
}, {
  source: "location",
  target: "jurisdiction",
  when: {
    source: {
      type: "patent"
    },
    target: {
      type: "patent"
    }
  }
}, {
  source: "keywords",
  target: "keyword",
  convert: Converters.KEYWORDS
}, {
  source: "language",
  target: "language",
  convert: Converters.PICK
}, {
  source: "langid",
  target: "language",
  when: {
    source: {
      language: false
    },
    target: false
  }
}, {
  source: "note",
  target: "note"
}, {
  source: "addendum",
  target: "note",
  when: {
    source: {
      note: false
    },
    target: false
  }
}, {
  source: "eid",
  target: "number",
  when: {
    target: {
      type: ["article-journal"]
    }
  }
}, {
  source: ["isan", "ismn", "isrn", "iswc"],
  target: "number",
  convert: Converters.STANDARD_NUMBERS,
  when: {
    source: {
      [TYPE](type) {
        return type !== "patent";
      }
    },
    target: {
      type(type) {
        return type !== "patent";
      }
    }
  }
}, {
  source: "number",
  target: "number",
  when: {
    source: {
      [TYPE]: ["patent", "report", "techreport", "legislation"]
    },
    target: {
      type: ["patent", "report", "legislation"]
    }
  }
}, {
  source: "origdate",
  target: "original-date",
  convert: Converters.DATE
}, {
  source: "origlocation",
  target: "original-publisher-place",
  convert: Converters.PICK
}, {
  source: "origpublisher",
  target: "original-publisher",
  convert: Converters.PICK
}, {
  source: "origtitle",
  target: "original-title"
}, {
  source: "pages",
  target: "page",
  when: {
    source: {
      bookpagination: [void 0, "page"]
    }
  },
  convert: Converters.PAGES
}, {
  source: "pagetotal",
  target: "number-of-pages"
}, {
  source: "part",
  target: "part-number"
}, {
  source: ["eprint", "eprinttype"],
  target: "PMID",
  convert: Converters.EPRINT
}, {
  source: "location",
  target: "publisher-place",
  convert: Converters.PICK
}, {
  source: "publisher",
  target: "publisher",
  convert: Converters.PICK,
  when: {
    source: true,
    target: {
      type: ["article", "article-journal", "article-magazine", "article-newspaper", "bill", "book", "broadcast", "chapter", "classic", "collection", "dataset", "document", "entry", "entry-dictionary", "entry-encyclopedia", "event", "figure", "graphic", "hearing", "interview", "legal_case", "legislation", "manuscript", "map", "motion_picture", "musical_score", "pamphlet", "patent", "performance", "periodical", "personal_communication", "post", "post-weblog", "regulation", "review", "review-book", "software", "song", "speech", "standard", "treaty"]
    }
  }
}, {
  source: "organization",
  target: "publisher",
  convert: Converters.PICK,
  when: {
    source: {
      publisher: false
    },
    target: {
      type: ["paper-conference", "webpage"]
    }
  }
}, {
  source: "institution",
  target: "publisher",
  convert: Converters.PICK,
  when: {
    source: {
      publisher: false,
      organization: false
    },
    target: {
      type: ["report", "thesis"]
    }
  }
}, {
  source: "howpublished",
  target: "publisher",
  convert: Converters.PICK,
  when: {
    source: {
      howpublished(howPublished) {
        return howPublished && !howPublished.startsWith("http");
      },
      publisher: false,
      organization: false,
      institution: false
    },
    target: {
      type: "manuscript"
    }
  }
}, {
  source: ["pages", "bookpagination"],
  target: "section",
  when: {
    source: {
      bookpagination: "section"
    },
    target: {
      page: false
    }
  },
  convert: {
    toTarget(section) {
      return section;
    },
    toSource(section) {
      return [section, "section"];
    }
  }
}, {
  source: "pubstate",
  target: "status",
  convert: Converters.STATUS
}, {
  source: "shorttitle",
  target: "title-short"
}, {
  source: "shorttitle",
  target: "shortTitle",
  when: {
    source: false,
    target: {
      "title-short": false
    }
  }
}, {
  source: ["title", "subtitle", "titleaddon"],
  target: "title",
  convert: Converters.TITLE
}, {
  source: "translator",
  target: "translator",
  convert: Converters.NAMES
}, {
  source: "url",
  target: "URL"
}, {
  source: "howpublished",
  target: "URL",
  convert: Converters.HOW_PUBLISHED,
  when: {
    source: {
      url: false
    },
    target: false
  }
}, {
  source: "version",
  target: "version"
}, {
  source: "volume",
  target: "volume"
}, {
  source: "volumes",
  target: "number-of-volumes"
}, {
  source: ["issuetitle", "issuesubtitle", "issuetitleaddon"],
  target: "volume-title",
  convert: Converters.TITLE
}]);

// node_modules/@citation-js/plugin-bibtex/lib-mjs/mapping/crossref.js
function ownKeys3(e, r) {
  var t = Object.keys(e);
  if (Object.getOwnPropertySymbols) {
    var o = Object.getOwnPropertySymbols(e);
    r && (o = o.filter(function(r2) {
      return Object.getOwnPropertyDescriptor(e, r2).enumerable;
    })), t.push.apply(t, o);
  }
  return t;
}
function _objectSpread3(e) {
  for (var r = 1; r < arguments.length; r++) {
    var t = null != arguments[r] ? arguments[r] : {};
    r % 2 ? ownKeys3(Object(t), true).forEach(function(r2) {
      _defineProperty3(e, r2, t[r2]);
    }) : Object.getOwnPropertyDescriptors ? Object.defineProperties(e, Object.getOwnPropertyDescriptors(t)) : ownKeys3(Object(t)).forEach(function(r2) {
      Object.defineProperty(e, r2, Object.getOwnPropertyDescriptor(t, r2));
    });
  }
  return e;
}
function _defineProperty3(e, r, t) {
  return (r = _toPropertyKey3(r)) in e ? Object.defineProperty(e, r, { value: t, enumerable: true, configurable: true, writable: true }) : e[r] = t, e;
}
function _toPropertyKey3(t) {
  var i = _toPrimitive3(t, "string");
  return "symbol" == typeof i ? i : i + "";
}
function _toPrimitive3(t, r) {
  if ("object" != typeof t || !t) return t;
  var e = t[Symbol.toPrimitive];
  if (void 0 !== e) {
    var i = e.call(t, r || "default");
    if ("object" != typeof i) return i;
    throw new TypeError("@@toPrimitive must return a primitive value.");
  }
  return ("string" === r ? String : Number)(t);
}
var BOOK = /* @__PURE__ */ new Set(["book", "inbook", "bookinbook", "suppbook"]);
var BOOK_PART = /* @__PURE__ */ new Set(["inbook", "bookinbook", "suppbook"]);
var COLLECTION = /* @__PURE__ */ new Set(["collection", "reference", "incollection", "inreference", "suppcollection"]);
var COLLECTION_PART = /* @__PURE__ */ new Set(["incollection", "inreference", "suppcollection"]);
var PROCEEDINGS = /* @__PURE__ */ new Set(["proceedings", "inproceedings"]);
var PROCEEDINGS_PART = /* @__PURE__ */ new Set(["inproceedings"]);
var PERIODICAL_PART = /* @__PURE__ */ new Set(["article", "suppperiodical"]);
var TITLE_MAP = {
  mvbook: ["main", BOOK],
  mvcollection: ["main", COLLECTION],
  mvreference: ["main", COLLECTION],
  mvproceedings: ["main", PROCEEDINGS],
  book: ["book", BOOK_PART],
  collection: ["book", COLLECTION_PART],
  reference: ["book", COLLECTION_PART],
  proceedings: ["book", PROCEEDINGS_PART],
  periodical: ["journal", PERIODICAL_PART]
};
function crossref(target, entry, registry) {
  if (entry.crossref in registry) {
    const parent = registry[entry.crossref];
    if (parent.properties === entry) {
      return entry;
    }
    const data = _objectSpread3({}, crossref(parent.type, parent.properties, registry));
    delete data.ids;
    delete data.crossref;
    delete data.xref;
    delete data.entryset;
    delete data.entrysubtype;
    delete data.execute;
    delete data.label;
    delete data.options;
    delete data.presort;
    delete data.related;
    delete data.relatedoptions;
    delete data.relatedstring;
    delete data.relatedtype;
    delete data.shortand;
    delete data.shortandintro;
    delete data.sortkey;
    if ((parent.type === "mvbook" || parent.type === "book") && BOOK_PART.has(target)) {
      data.bookauthor = data.author;
    }
    if (parent.type in TITLE_MAP) {
      const [prefix, targets] = TITLE_MAP[parent.type];
      if (targets.has(target)) {
        data[prefix + "title"] = data.title;
        data[prefix + "subtitle"] = data.subtitle;
        if (prefix !== "journal") {
          data[prefix + "titleaddon"] = data.titleaddon;
        }
        delete data.title;
        delete data.subtitle;
        delete data.titleaddon;
        delete data.shorttitle;
        delete data.sorttitle;
        delete data.indextitle;
        delete data.indexsorttitle;
      }
    }
    return Object.assign(data, entry);
  }
  return entry;
}
export {
  biblatex_default as biblatexMapping,
  bibtexGrammar,
  config_default as config,
  constants_exports as constants,
  crossref,
  parse as parseFile,
  parse2 as parseValue,
  takeWarnings,
  valueGrammar
};
