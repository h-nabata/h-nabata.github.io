(() => {
  const symbols = (
    "H He Li Be B C N O F Ne Na Mg Al Si P S Cl Ar K Ca Sc Ti V Cr Mn Fe Co Ni Cu Zn " +
    "Ga Ge As Se Br Kr Rb Sr Y Zr Nb Mo Tc Ru Rh Pd Ag Cd In Sn Sb Te I Xe Cs Ba La Ce Pr " +
    "Nd Pm Sm Eu Gd Tb Dy Ho Er Tm Yb Lu Hf Ta W Re Os Ir Pt Au Hg Tl Pb Bi Po At Rn Fr Ra " +
    "Ac Th Pa U Np Pu Am Cm Bk Cf Es Fm Md No Lr Rf Db Sg Bh Hs Mt Ds Rg Cn Nh Fl Mc Lv Ts Og"
  ).split(" ");
  const atomicNumbers = new Map(symbols.map((symbol, index) => [symbol, index + 1]));
  const numeric = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[EeDd][+-]?\d+)?$/;
  const number = value => numeric.test(value) ? Number(value.replace(/[dD]/, "E")) : NaN;
  const chargePattern = /^([+-]?\d+)\s+([+-]?\d+)$/;
  const jobPattern = /^(?:FREQ|MIN|SADDLE(?:\+IRC)?|IRC|LUP|ADDF|LADD|SCW|2PSHS|MC-AFIR|SC-AFIR(?:10|[2-9])?|DS-AFIR|REPATH|RESTRUCT|REENERGY|RCMC|GRRM)$/;
  const requiresInfile = new Set(["LUP", "REPATH", "RESTRUCT", "REENERGY", "RCMC"]);
  const doubleEnded = new Set(["2PSHS", "SCW", "DS-AFIR"]);
  const afirSearch = /^(?:MC-AFIR|SC-AFIR(?:10|[2-9])?)$/;
  const gaussianDirectives = new Set([
    "chk", "oldchk", "mem", "nproc", "nprocshared", "nproclinda", "lindaworkers",
    "cpu", "gpucpu", "rwf", "int", "d2e", "nosave", "save", "subst", "kjob"
  ]);
  const grrmDirectives = new Set(["infile", "link"]);
  const coordinateSections = new Map([
    ["externalatoms", "External Atoms"], ["frozenatoms", "Frozen Atoms"],
    ["reactant", "Reactant"], ["product", "Product"]
  ]);
  const optionBlocks = new Map([
    ["addinteraction", "Add Interaction"], ["bondcondition", "Bond Condition"],
    ["prioritypath", "Priority Path"], ["readmultipleinfile", "ReadMultipleInFile"],
    ["readcommongeometry", "ReadCommonGeometry"], ["secondinput", "Second Input"],
    ["gauinpb", "GauInpB"], ["tmoleinpb", "TmoleInpB"], ["molproinput", "Molpro Input"]
  ]);
  const externalBlocks = new Set(["secondinput", "gauinpb", "tmoleinpb", "molproinput"]);
  const molproBlocks = new Map([["stable=opt", "Stable=Opt"], ["heslow", "HESLOW"], ["sphigh", "SPHIGH"]]);
  const optionKey = line => line.toLowerCase().replace(/\s/g, "");
  const link1 = /^--\s*link1\s*--$/i;
  const fragmentPattern = /^fragm\.?\s*(\d+)\s*=\s*(.*)$/i;
  const targetPattern = /^(target|universalforcetarget|decdctarget|dcdectarget|bondcontarget|matchdectarget)\b\s*(.*)$/i;
  const gammaPattern = /^gamma\b\s*=\s*(\S+)(?:\s+set\s+(\S+))?$/i;
  const gammaName = /^(gamma|ganma|gammaa)\b/i;
  const positiveInt = value => /^\+?\d+$/.test(value) && Number.isSafeInteger(+value) && +value > 0;
  // GRRM17 / List of Options. Restrict value checks to known options. Unknown
  // keywords may be extensions, and some keywords (SC, Opt, etc.) can repeat.
  const numericOptions = new Map();
  function rule(names, format, valid) {
    for (const key of names.toLowerCase().split(" ")) numericOptions.set(key, {format, valid});
  }
  rule("GauProc GauMem GmsProc MolMem SiestaProc TmoleProc NSample NFault NRUN NLowest MaxIRCStep MaxPath STOPPath MaxLUPITR DownSize DownInitSize LUPSize UpSize InitSize Node OptCheck SCGO_mLatest SCGO_nLowest SCGO_pLatest DownDC UpDC UpFC SymmetryNumber",
    "正の整数を1つ", v => v.length === 1 && positiveInt(v[0]));
  rule("MinFC SaddleFC DownFC", "正の整数または -1 を1つ",
    v => v.length === 1 && (v[0] === "-1" || positiveInt(v[0])));
  rule("MaxOPTCYCL", "0以上の整数を1つ",
    v => v.length === 1 && (positiveInt(v[0]) || /^0+$/.test(v[0])));
  rule("NumDiffE NumDiffF MaxStepSize MaxStepSize-S Pressure RTemperature TimeScale ScaleStructCheckThreshold SC-MaxDist MatchDecScale NoBondRearrange",
    "正の数を1つ", v => v.length === 1 && number(v[0]) > 0);
  rule("Temperature", "0以上の温度を1つ", v => v.length === 1 && number(v[0]) >= 0);
  rule("SIML_Temperature", "正の温度を1～3個、空白で区切って",
    v => v.length >= 1 && v.length <= 3 && v.every(x => number(x) > 0));
  rule("ShiftE AddUniversalForce AddUniversalForce(InterOnly) DS-BETA MaxEnergy", "数値を1つ", v => v.length === 1);
  rule("RandBox-X RandBox-Y RandBox-Z", "下限と上限を小さい順に空白で区切って",
    v => v.length === 2 && number(v[0]) <= number(v[1]));
  rule("StructCheckThreshold SC-HighLimit", "数値を3つ、空白で区切って", v => v.length === 3);
  const scalar = line => line.replace(/^symmetry\s+number\b/i, "SymmetryNumber")
    .match(/^([\w-]+(?:\(InterOnly\))?)\s*(.*)$/i);
  const isOption = line => !/^[a-z]{1,2}\s+[+.\d-]/i.test(line) && (optionBlocks.has(optionKey(line)) ||
    numericOptions.has(scalar(line)?.[1].toLowerCase()) ||
    /^(?:nofc|moguess=|sublink=|atommass|eqonly|eigencheck|noeigencheck|keepintfiles|secondinput|gamma=|target=|fragm\.|opt=|sc=|derivative=|readpart-|firstonly)/.test(optionKey(line)) ||
    /^(?:modelf|optx|microit)\b/i.test(line));

  function repeated(seen, key, label, i, report) {
    if (seen.has(key)) report("warning", label + " が重複しています",
      (seen.get(key) + 1) + "行目にも指定があります。どちらを使うか確認してください。", i);
    else seen.set(key, i);
  }

  function checkDirective(line, index, header, report) {
    const match = line.match(/^%\s*([\w-]+)(?=\s|=|$)/);
    if (!match) return;
    const name = match[1].toLowerCase();
    const assignment = line.slice(match[0].length).match(/^\s*=\s*(.*)$/);

    if (gaussianDirectives.has(name)) {
      const replacement = name === "mem" ? " GaussianのメモリはOptions内のGauMem（単位MW）で指定します。"
        : /^(nproc|nprocshared)$/.test(name) ? " Gaussianのプロセッサ数はOptions内のGauProcで指定します。"
        : /^(chk|oldchk)$/.test(name) ? " 既存のチェックポイントから軌道を読む場合はOptions内のMO GUESSを確認してください。"
        : "";
      report("error", "%" + match[1] + " はGaussianのLink 0指令です",
        "GRRMの入力では設定として使えません。" + replacement, index);
      return;
    }
    // GRRM also allows percent-prefixed comments in the preamble.
    if (!grrmDirectives.has(name)) return;
    if (!header) {
      report("error", "%" + name + " の位置を確認してください", "GRRMの % 指令は # のジョブ指定より前に置きます。", index);
      return;
    }
    if (!assignment?.[1] || assignment[1].startsWith("=")) {
      const example = name === "infile" ? "%infile=previous_job" : "%link=siesta-3.1";
      report("error", "%" + name + " に値が必要です", example + " のように指定してください。", index);
      return;
    }
    if (header.has(name)) report("warning", "%" + name + " が重複しています", "指定を1行にまとめてください。", index);
    header.set(name, assignment[1]);
  }

  function readGeometry(lines, start, job, report) {
    const sections = new Map([["initial", {atoms: [], lines: [], line: start}]]);
    const positions = new Map();
    const parts = new Set();
    let section = sections.get("initial");
    let sectionKey = "initial";
    let complete = true;
    let i = start;
    let gap = null;
    for (; i < lines.length; i++) {
      const line = lines[i];
      if (!line) {
        gap ??= i;
        continue;
      }
      if (/^options?:?$/i.test(line)) {
        if (!/^options$/i.test(line)) report("error", "Options の綴りを確認してください", "見出しは Options と記述します。", i);
        if (gap !== null) report("warning", "座標とOptionsの間に空行があります", "Optionsを座標の直後に置いてください。", gap);
        i++;
        break;
      }
      if (link1.test(line)) break;
      const key = optionKey(line);
      if (isOption(line)) {
        report("error", "Options 行がありません", "座標とオプションの間に Options を置いてください。", i);
        break;
      }
      if (gap !== null) {
        report("warning", "座標欄に空行があります", "電荷・多重度から座標欄の末尾までは空行を挟まず記述してください。", gap);
        gap = null;
      }
      if (line.startsWith("%")) {
        checkDirective(line, i, null, report);
        continue;
      }
      if (coordinateSections.has(key)) {
        if (sections.has(key)) report("warning", coordinateSections.get(key) + " が重複しています", "座標欄の見出しを確認してください。", i);
        else sections.set(key, {atoms: [], lines: [], line: i});
        if (key === "externalatoms" && (sections.has("frozenatoms") || sections.has("reactant"))) {
          report("warning", "External Atoms の位置を確認してください",
            "初期構造の直後に置きます。Reactant 側では外部原子の座標を見出しなしで続けてください。", i);
        }
        if (key === "frozenatoms" && doubleEnded.has(job) && !sections.has("reactant")) {
          report("warning", "Frozen Atoms の位置を確認してください",
            job + " では Reactant の座標の後に固定原子をまとめて指定します。", i);
        }
        section = sections.get(key);
        sectionKey = key;
        continue;
      }
      const [label, x, y, z, part] = line.split(/\s+/);
      const xyz = [x, y, z].map(number);
      if (!/^[A-Za-z]{1,2}$/.test(label) || !xyz.every(Number.isFinite)) {
        report("error", "直交座標を読み取れません", "元素記号と3つの数値を指定してください。GRRMの座標欄はZ-matrixに対応しません。", i);
        complete = false;
        continue;
      }
      // TV entries define lattice vectors. Part numbers and ONIOM fields follow XYZ.
      if (label.toUpperCase() === "TV") {
        // One- and two-dimensional lattices are allowed. Check independence
        // using the component perpendicular to all previous lattice vectors.
        const vectors = section.vectors ??= [];
        const length = Math.hypot(...xyz);
        let residual = xyz.map(x => x / length);
        for (const v of vectors) {
          const dot = v.reduce((sum, x, j) => sum + x * residual[j], 0);
          residual = residual.map((x, j) => x - dot * v[j]);
        }
        const norm = Math.hypot(...residual);
        if (vectors.length >= 3 || !(norm > 1e-12)) {
          report("warning", "TV の格子ベクトルを確認してください", "長さが0でなく、互いに一次独立なベクトルを3本まで指定できます。", i);
        } else vectors.push(residual.map(x => x / norm));
        continue;
      }
      const symbol = label[0].toUpperCase() + label.slice(1).toLowerCase();
      if (!atomicNumbers.has(symbol)) {
        report("warning", "元素記号を原子番号に変換できません", label + " の綴りを確認してください。", i);
      } else if (symbol !== label) {
        report("warning", "元素記号の大文字・小文字を確認してください", label + " は " + symbol + " と表記します。", i);
      }
      if (sectionKey === "initial" && positiveInt(part)) parts.add(Number(part));
      if (job === "MC-AFIR" && part && /^[+\-.\d]/.test(part) && !positiveInt(part) && !/^0+$/.test(part)) {
        report("warning", "分子の区分番号を確認してください", "ランダム配置する分子には1から始まる整数を指定します。", i);
      }
      // Randomly placed parts may be centred at the same origin. Coordinates
      // on different endpoints must never be compared as a single structure.
      const frame = /^(?:reactant|product)$/.test(sectionKey) ? sectionKey : "initial";
      const position = frame + ":" + (positiveInt(part) ? Number(part) : 0) + ":" + xyz.join(",");
      if (positions.has(position)) report("warning", "原子の座標が重複しています",
        (positions.get(position) + 1) + "行目と同じ位置です。座標の転記ミスがないか確認してください。", i);
      else positions.set(position, i);
      section.atoms.push(symbol);
      section.lines.push(i);
    }

    const initial = sections.get("initial").atoms;
    if (!initial.length) {
      report("error", "初期座標がありません", "電荷・多重度の次の行から原子の直交座標を記述してください。", start - 1);
    }
    for (const [key, entry] of sections) {
      if (key !== "initial" && !entry.atoms.length) {
        report("error", coordinateSections.get(key) + " の座標がありません", "見出しの直後に原子の直交座標を記述してください。", entry.line);
      }
    }
    const external = sections.get("externalatoms")?.atoms ?? [];
    const frozen = sections.get("frozenatoms")?.atoms ?? [];
    const atoms = [...initial, ...external, ...frozen];
    const reactant = sections.get("reactant");
    if (doubleEnded.has(job) && !reactant) {
      report("error", "Reactant の座標がありません", job + "では初期座標の後に Reactant ともう一方の端点の座標を指定します。", start - 1);
    }
    if (complete && initial.length) {
      const endpoints = [[reactant, [...initial, ...external], "Reactant"]];
      if (!external.length && !frozen.length) endpoints.push([sections.get("product"), initial, "Product"]);
      for (const [endpoint, reference, name] of endpoints) {
        if (!endpoint?.atoms.length) continue;
        const mismatch = endpoint.atoms.findIndex((symbol, j) => symbol !== reference[j]);
        if (endpoint.atoms.length !== reference.length || mismatch !== -1) {
          const detail = endpoint.atoms.length !== reference.length
            ? "初期構造の対応する原子は " + reference.length + " 個です。" + name + " には " + endpoint.atoms.length + " 個あります。"
            : (mismatch + 1) + " 番目の元素は初期構造で " + reference[mismatch] + "、" + name + " で " + endpoint.atoms[mismatch] + " です。";
          report("warning", name + " の原子数または元素順序が一致しません", detail, endpoint.lines[mismatch] ?? endpoint.line);
        }
      }
    }
    const protons = complete && initial.length && atoms.every(symbol => atomicNumbers.has(symbol))
      ? atoms.reduce((sum, symbol) => sum + atomicNumbers.get(symbol), 0) : null;
    return {atoms, protons, complete: complete && initial.length > 0, active: initial.length, parts, next: i};
  }

  function checkSpin(match, line, protons, report, prefix = "") {
    const charge = Number(match[1]), multiplicity = Number(match[2]);
    if (!Number.isSafeInteger(charge) || !Number.isSafeInteger(multiplicity) || multiplicity < 1) {
      report("error", prefix + "電荷またはスピン多重度が不正です", "電荷は整数、多重度は1以上の整数で指定してください。", line);
      return;
    }
    if (protons !== null) {
      const electrons = protons - charge;
      const detail = "入力座標と電荷から求めた電子数は " + electrons + "、指定された多重度は " + multiplicity + " です。";
      if (electrons < 0 || multiplicity - 1 > electrons) {
        report("error", prefix + "電子数とスピン多重度の組み合わせが不正です", detail + "電荷・原子組成・多重度を確認してください。", line);
      } else if (electrons % 2 === multiplicity % 2) {
        report("warning", prefix + "電子数とスピン多重度の偶奇が一致しません", detail + "偶数電子なら奇数、奇数電子なら偶数の多重度を指定します。", line);
      }
    }
    return {charge, multiplicity};
  }

  function checkAtomList(value, label, atomCount, index, report, isEQ = false) {
    // Validate intervals directly. A pasted range such as 1-999999999 must
    // not allocate one entry per atom. EQ indices, unlike atoms, start at 0.
    const ranges = [];
    const items = value.trim().replace(/\s+/g, " ").replace(/ *([,-]) */g, "$1").split(/[ ,]/);
    const kind = isEQ ? "EQ番号" : "原子番号";
    for (const item of items) {
      const match = item.match(/^(-?\d+)(?:-(-?\d+))?$/);
      if (!match) {
        report("warning", label + " の" + kind + "を読み取れません",
          "番号を " + (isEQ ? "0-2,5" : "1-3,5") + " のように指定します。空の項目や区切り文字を確認してください。", index);
        return;
      }
      const first = Number(match[1]);
      const last = Number(match[2] ?? first);
      if (!Number.isSafeInteger(first) || !Number.isSafeInteger(last) ||
        first < (isEQ ? 0 : 1) || last < first || (atomCount && last > atomCount)) {
        const limit = isEQ ? "0以上" : atomCount ? "1～" + atomCount : "1以上";
        report("warning", label + " の" + kind + "が範囲外です",
          item + " を指定しています。" + kind + "は " + limit + " の整数で、範囲は昇順で指定してください。", index);
        return;
      }
      ranges.push({first, last});
    }
    ranges.sort((a, b) => a.first - b.first);
    for (let i = 1; i < ranges.length; i++) {
      if (ranges[i].first <= ranges[i - 1].last) {
        report("warning", label + " の" + kind + "が重複しています",
          ranges[i].first + " が同じリスト内に複数回含まれています。", index);
        break;
      }
    }
  }

  function checkInteraction(block, line, i, atomCount, report) {
    if (/^fragm(?:\.|\d|\b)/i.test(line)) {
      const fragment = line.match(fragmentPattern);
      if (!fragment || !positiveInt(fragment[1])) {
        report("warning", "Fragm. の番号または書式を確認してください", "Fragm.1 = 1-3,5 のように正の整数の番号と原子を指定します。", i);
        return;
      }
      repeated(block.fragments, +fragment[1], "Fragm." + fragment[1], i, report);
      checkAtomList(fragment[2], "Fragm.", atomCount, i, report);
    } else if (/^[+\-.\d]/.test(line)) {
      // GRRM17 / Adding AFIR function allows a sign or pair-specific energy
      // in the third column. Resolve references only once the block closes.
      const [a, b, strength, extra] = line.split(/\s+/);
      if (!positiveInt(a) || !positiveInt(b) || extra ||
        (strength && !/^(?:plus|minus|[+-])$/i.test(strength) && !Number.isFinite(number(strength)))) {
        report("warning", "フラグメント対の書式を確認してください", "1 2、1 2 -、1 2 100 のように指定します。", i);
      } else {
        block.pairs.push({a: +a, b: +b, line: i});
      }
    }
  }

  function checkPairs(block, job, report) {
    const {fragments, pairs} = block;
    if ((fragments.size || job === "MIN" || (job === "MC-AFIR" && !block.hasTarget)) && !pairs.length) {
      report("warning", "Add Interaction 内にフラグメント対がありません",
        "手動で力を加える場合は Fragm.1、Fragm.2 などを定義し、その番号を 1 2 のように指定します。", block.line);
    }
    for (const {a, b, line} of pairs) {
      if (a === b) report("warning", "同じフラグメントが対に指定されています", "異なるフラグメントの番号を2つ指定してください。", line);
      const missing = [...new Set([a, b])].filter(n => !fragments.has(n));
      if (missing.length) report("error", "未定義のフラグメントを参照しています",
        missing.map(n => "Fragm." + n).join("、") + " がこの Add Interaction 内にありません。原子番号とフラグメント番号を区別してください。", line);
    }
  }

  // Suggest only a single likely typing error in frequently used assignments.
  // Unrecognized names can be valid extensions. Do not guess their values.
  const assignmentNames = ["GauProc", "GauMem", "NSample", "NFault", "MaxIRCStep",
    "MaxStepSize", "MaxOPTCYCL", "MaxLUPITR", "LUPSize", "Temperature", "Pressure",
    "TimeScale", "SIML_Temperature", "StructCheckThreshold"];
  function nearSpelling(word, expected) {
    if (Math.abs(word.length - expected.length) > 1) return false;
    let i = 0;
    while (i < word.length && word[i] === expected[i]) i++;
    if (word.length !== expected.length) {
      return word.length > expected.length ? word.slice(i + 1) === expected.slice(i)
        : word.slice(i) === expected.slice(i + 1);
    }
    return i < word.length && (word.slice(i + 1) === expected.slice(i + 1) ||
      (word[i] === expected[i + 1] && word[i + 1] === expected[i] && word.slice(i + 2) === expected.slice(i + 2)));
  }

  // ModelF(Smooth) and OptX=(Seam,...) are both documented notations.
  // Check known scalar arguments, leaving extension flags intact.
  function checkArguments(name, tail, i, report) {
    if (!tail) return;
    const args = tail.replace(/^=\s*/, "");
    let depth = 0;
    for (const c of args) {
      if (c === "(") depth++;
      if (c === ")" && --depth < 0) break;
    }
    if (depth || !args || /^\(\s*\)$|(?:^|[(,])\s*,|,\s*(?:\)|$)/.test(args)) {
      report("warning", name + " の引数を確認してください", "括弧の対応とカンマの前後の値を確認してください。", i);
    }
    const keys = name.toLowerCase() === "microit" ? ["coupledist"] : ["modelparam", "maxgap"];
    const seen = new Map();
    for (const field of args.replace(/^\(/, "").replace(/\)$/, "").split(",")) {
      const match = field.trim().match(/^(ModelParam|MaxGap|CoupleDist)\b(.*)$/i);
      const key = match?.[1].toLowerCase();
      if (!keys.includes(key)) continue;
      const value = match[2].match(/^\s*=\s*(\S+)$/)?.[1];
      const valid = key === "coupledist" ? positiveInt(value) : Number.isFinite(number(value)) && number(value) > 0;
      if (!valid) report("warning", name + " の " + match[1] + " の値を確認してください",
        "= の後に" + (key === "coupledist" ? "正の整数" : "正の数") + "を指定してください。", i);
      repeated(seen, key, match[1], i, report);
    }
  }

  function checkAssignment(line, i, seen, report) {
    const option = scalar(line);
    const name = option?.[1];
    const key = name?.toLowerCase();
    const spec = numericOptions.get(key);
    if (spec) {
      // NoBondRearrange has a default scale; the site's LUP and DS-AFIR examples use bare SaddleFC.
      if ((key === "saddlefc" || key === "nobondrearrange") && !option[2]) return;
      const values = option[2].startsWith("=") ? option[2].slice(1).trim().split(/\s+/) : [];
      if (!values.every(v => Number.isFinite(number(v))) || !spec.valid(values)) {
        report("warning", name + " の値を確認してください", "= に続けて" + spec.format + "指定してください。", i);
      }
      if (!key.startsWith("adduniversalforce")) repeated(seen, key, name, i, report);
    } else if (/^(?:eq-selection|siml_initeqs)$/i.test(name)) {
      if (!option[2].startsWith("=")) report("warning", name + " に = がありません", "オプション名とEQ番号の間に = を置きます。", i);
      else checkAtomList(option[2].slice(1), name, 0, i, report, true);
    } else if (/^(?:mo\s*guess|hessian\s*guess|sub\s*link)\b/i.test(line) && !/^[^=]+=\s*[^=\s]/.test(line)) {
      report("warning", "ファイル名またはプログラム名を確認してください", "オプション名に続けて = と参照先を指定します。", i);
    } else if (/^(?:modelf|optx|microit)$/i.test(name)) {
      seen.set(key, i);
      checkArguments(name, option[2], i, report);
      if (key === "optx" && /\bseam\b/i.test(line) && /\bconical\b/i.test(line)) {
        report("warning", "OptX の指定が競合しています", "Seam と Conical はどちらか一方を指定してください。", i);
      }
      if (key === "microit" && /\bnocoupling\b/i.test(line) && /\bcoupledist\b/i.test(line)) {
        report("warning", "MicroIt の指定が競合しています", "NoCoupling と CoupleDist はどちらか一方を指定してください。", i);
      }
    } else if (key === "sc" && /^=\s*pathpara\b/i.test(option[2])) {
      const part = option[2].match(/^=\s*pathpara\s*-\s*(\d+)\s*\/\s*(\d+)$/i);
      if (!part || !positiveInt(part[1]) || !positiveInt(part[2]) || +part[1] > +part[2]) {
        report("warning", "SC = PathPara の分割指定を確認してください", "PathPara-m/M の形式で、分割数 M と 1～M の担当番号 m を指定します。", i);
      } else repeated(seen, "pathpara", "SC = PathPara", i, report);
    } else if (/^[\w-]+\s*=$/.test(line)) {
      report("warning", name + " の値がありません", "= の後に指定する値を確認してください。", i);
    } else if (option?.[2].startsWith("=") && /^[a-z_]{5,24}$/.test(key)) {
      const matches = assignmentNames.filter(n => nearSpelling(key, n.toLowerCase()));
      if (matches.length === 1) report("warning", name + " の綴りを確認してください",
        matches[0] + " を指定する場合は綴りを修正してください。独自のオプションは使用するバージョンの仕様を確認してください。", i);
    }
  }

  function checkCombinations(seen, job, geom, header, report) {
    for (const [a, b] of [["EigenCheck", "NoEigenCheck"], ["SC=InterOnly", "SC=IntraOnly"],
      ["PTOnly", "SkipPT"], ["Opt=Tight", "Opt=Loose"], ["Opt=Tight", "Opt=VeryLoose"],
      ["Opt=Loose", "Opt=VeryLoose"], ["Derivative=Force", "Derivative=Energy"]]) {
      const first = seen.get(optionKey(a));
      const second = seen.get(optionKey(b));
      if (first !== undefined && second !== undefined) {
        report("warning", a + " と " + b + " が競合しています",
          (Math.min(first, second) + 1) + "行目の設定とどちらを使うか確認してください。", Math.max(first, second));
      }
    }
    if (job.startsWith("SC-AFIR")) {
      if (seen.has("pathpara") && !seen.has("firstonly")) {
        report("warning", "SC = PathPara に FirstOnly がありません", "GRRM17で探索経路を分割する場合は FirstOnly を併記します。", seen.get("pathpara"));
      }
      const latest = seen.get("scgo_mlatest") ?? seen.get("scgo_platest");
      if (seen.has("scgo_nlowest") !== (latest !== undefined)) {
        report("warning", "SCGO の停止条件が不足しています",
          "SCGO_nLowest と、SCGO_mLatest または SCGO_pLatest を組み合わせて指定します。", latest ?? seen.get("scgo_nlowest"));
      }
    }
    if (seen.has("nofc") && /^(?:2PSHS|SCW|ADDF)$/.test(job)) {
      report("warning", job + " での NOFC を確認してください", "GRRM17ではこのジョブに NOFC を指定できません。", seen.get("nofc"));
    }
    if (!header.has("link") && !seen.has("secondinput")) {
      for (const name of ["OptX", "ModelF"]) {
        if (seen.has(optionKey(name))) report("warning", name + " に Second Input がありません",
          "第2状態の計算方法・電荷・多重度を Second Input と END の間に記述してください。", seen.get(optionKey(name)));
      }
    }
    if (geom.complete && !geom.parts.size) {
      for (const name of ["SC=InterOnly", "SC=IntraOnly", "Opt=Fragment", "Opt=Fragment=Independent"]) {
        if (seen.has(optionKey(name))) report("warning", name + " の分子区分がありません",
          "初期座標の末尾に分子の区分番号を指定してください。Fragm. の番号とは別の指定です。", seen.get(optionKey(name)));
      }
    }
  }

  function checkOptions(lines, geom, job, header, routeLine, report) {
    const start = geom.next;
    const atomCount = geom.complete ? geom.atoms.length : 0;
    const isMolpro = /^molpro/i.test(header.get("link") ?? "");
    const seen = new Map();
    let block = null;
    let hasInteraction = false;
    let hasSublink = false;
    let gap = null;
    const finish = closed => {
      if (!closed) report("error", block.name + " の END がありません", "ブロックを単独行の END で閉じてください。", block.line);
      if (block.secondState && block.hasContent && !block.hasSpin) {
        report("error", "Second Input に電荷・スピン多重度がありません",
          "第2状態の計算方法の次の行に、電荷とスピン多重度を整数2つで指定してください。", block.line);
      }
      if (block.key === "addinteraction" && !block.hasGamma) {
        report("warning", "Add Interaction 内に GAMMA がありません", "GAMMA = 100 のように衝突エネルギーを指定してください。", block.line);
      }
      if (block.key === "addinteraction") checkPairs(block, job, report);
      if (!block.hasContent && closed && block.key !== "addinteraction") {
        report("warning", block.name + " の内容が空です", "見出しと END の間に入力が必要か確認してください。", block.line);
      }
      block = null;
    };

    for (let i = start; i < lines.length; i++) {
      const line = lines[i];
      if (block?.secondState && line && !/^end$/i.test(line)) {
        // Only Gaussian-style Second Input has the documented method/spin
        // header. Recover a missing END before another known GRRM option.
        const spin = line.match(chargePattern);
        if (isOption(line) || link1.test(line) || /^options$/i.test(line)) {
          finish(false);
        } else if (!block.hasContent && !spin) {
          block.hasContent = true;
          continue;
        } else if (!block.hasSpin) {
          if (!block.hasContent) report("error", "Second Input に計算方法がありません",
            "電荷・多重度の前の行に第2状態の計算方法を指定してください。", i);
          block.hasContent = block.hasSpin = true;
          if (spin) checkSpin(spin, i, geom.protons, report, "第2状態の");
          else report("error", "第2状態の電荷・スピン多重度を読み取れません",
            "第2状態の計算方法の次の行に、0 3 のように整数2つで指定してください。", i);
          continue;
        }
      }
      if (link1.test(line) && !block?.external) {
        report("error", "--Link1-- はGaussianの区切りです", "GRRMの1つの入力ファイルには1つのジョブを記述します。", i);
        break;
      }
      if (block?.external) {
        // The external program's input can contain its own blanks, delimiters and comments.
        if (/^end$/i.test(line)) finish(true);
        else if (line) block.hasContent = true;
        continue;
      }
      if (!line) {
        gap ??= i;
        continue;
      }
      if (gap !== null) {
        report("warning", "Options 内に空行があります", "Optionsとその各設定の間は空けずに記述してください。", gap);
        gap = null;
      }
      const key = optionKey(line);
      if (key === "options" || line.startsWith("#")) {
        report("error", key === "options" ? "Options が重複しています" : "Options にジョブ指定があります",
          "1つの入力にはジョブ指定と Options を1回ずつ記述します。", i);
        continue;
      }
      const molproBlock = isMolpro ? molproBlocks.get(key) : undefined;
      const blockName = optionBlocks.get(key) ?? molproBlock;
      if (block && key !== "end" && !blockName) block.hasContent = true;
      if (blockName) {
        if (block) finish(false);
        block = {key, name: blockName, line: i, hasGamma: false, fragments: new Map(), pairs: [],
          external: Boolean(molproBlock) || externalBlocks.has(key),
          secondState: key === "secondinput" && !header.has("link")};
        hasInteraction ||= key === "addinteraction";
        if (block.secondState) repeated(seen, key, blockName, i, report);
        else if (key === "secondinput" || key === "gauinpb") seen.set(key, i);
      } else if (key === "end") {
        if (block) finish(true);
        // Versions supporting other blocks also use END (e.g. after
        // ReadBareEnergy). Only diagnose unambiguous stray terminators.
        else if (i === start || /^end$/i.test(lines[i - 1])) report("warning", "対応するブロックのない END です",
          "直前のブロックをすでに閉じていないか確認してください。", i);
      } else if (line.startsWith("%")) {
        checkDirective(line, i, null, report);
      } else if (gammaName.test(line) && (!block || block.key === "addinteraction")) {
        if (!/^gamma\b/i.test(line)) {
          report("warning", "GAMMA の綴りを確認してください", "Add Interaction 内では GAMMA と記述します。", i);
        } else if (!block) {
          report("warning", "GAMMA が Add Interaction の外にあります", "GAMMA は Add Interaction と END の間に記述します。", i);
        } else {
          if (block.hasGamma) report("warning", "GAMMA が重複しています", "同じ Add Interaction 内の GAMMA を確認してください。", i);
          block.hasGamma = true;
          const gamma = line.match(gammaPattern);
          const values = gamma?.slice(1).filter(value => value !== undefined).map(number);
          if (!values?.every(Number.isFinite)) {
            report("warning", "GAMMA の値を読み取れません", "GAMMA = 100 または GAMMA = 100 set 50 の書式を確認してください。", i);
          } else if (values.some(value => value < 0)) {
            report("error", "GAMMA に負の値があります", "GAMMA の値には0以上を指定します。", i);
          } else if (values[1] > values[0]) {
            report("warning", "GAMMA の初期値が最終値を超えています", "GAMMA = 最終値 set 初期値 の順に指定します。", i);
          }
        }
      } else if ((!block || block.key === "addinteraction") && targetPattern.test(line)) {
        const [, label, rhs] = line.match(targetPattern);
        const inside = label.toLowerCase() === "target";
        if (inside !== Boolean(block)) report("warning", label + " の位置を確認してください",
          "この設定は Add Interaction の" + (inside ? "中" : "外") + "に記述します。", i);
        if (inside && block) block.hasTarget = true;
        if (!rhs.startsWith("=")) report("warning", label + " に = がありません", "オプション名と原子番号の間に = を置きます。", i);
        else checkAtomList(rhs.slice(1), label, atomCount, i, report);
      } else if (block?.key === "addinteraction") {
        if (numericOptions.has(scalar(line)?.[1].toLowerCase())) {
          report("warning", "Add Interaction 内に通常のオプションがあります", "オプションの前に END が必要か確認してください。", i);
          checkAssignment(line, i, seen, report);
        } else checkInteraction(block, line, i, atomCount, report);
      } else if (block?.key === "prioritypath") {
        const pair = line.match(/^(-?\d+)\s+(-?\d+)\s+(?:plus|minus|[+-])$/i);
        if (pair) checkAtomList(pair.slice(1).join(","), "Priority Path", atomCount, i, report);
        else report("warning", "Priority Path の書式を確認してください",
          "1 2 plus または 1 2 minus のように原子番号2つと力の向きを指定します。", i);
      } else if (!block && key === "atommass" && geom.complete) {
        // ATOM MASS has no END. It takes one line per reaction-centre atom,
        // excluding both external and frozen regions.
        const labelLine = i;
        while (i + 1 < lines.length && /^(?:[+-]?[.\d]|NaN$|Infinity$)/i.test(lines[i + 1])) {
          const mass = number(lines[++i]);
          if (!Number.isFinite(mass) || mass <= 0) report("warning", "ATOM MASS の値を確認してください", "各行に正の原子質量を1つ指定します。", i);
        }
        if (i - labelLine !== geom.active) report("warning", "ATOM MASS の行数が一致しません",
          "外部原子・固定原子を除く " + geom.active + " 原子に対して " + (i - labelLine) + " 行を読み取りました。", labelLine);
      } else if (!block) {
        if (/^read\s*part\b/i.test(line)) {
          const part = line.match(/^read\s*part\s*-\s*(\d+)\s*=\s*[^=\s].*$/i);
          if (!part || !positiveInt(part[1])) {
            report("warning", "Read Part の区分番号またはファイル名を確認してください",
              "Read Part-1 = previous_EQ_list.log のように指定してください。", i);
          } else {
            repeated(seen, "readpart-" + Number(part[1]), "Read Part-" + part[1], i, report);
            if (job === "MC-AFIR" && geom.complete && !geom.parts.has(Number(part[1]))) {
              report("warning", "Read Part の区分が初期座標にありません",
                "原子座標の末尾に分子の区分番号 " + part[1] + " がありません。Fragm. の番号とは別の指定です。", i);
            }
          }
        } else if (/^fragm(?:\.|\d|\b)/i.test(line)) {
          report("warning", "Fragm. が Add Interaction の外にあります", "Fragm. は Add Interaction と END の間に記述します。", i);
        } else if (/^(?:externalatoms|frozenatoms|reactant|product)$/.test(key) ||
          (/^[a-z]{1,2}\s/i.test(line) && line.split(/\s+/).slice(1, 4).filter(v => Number.isFinite(number(v))).length === 3)) {
          report("warning", "Options 内に座標の記述があります", "原子座標は Options の前に記述します。", i);
        } else {
          checkAssignment(line, i, seen, report);
        }
        if (/^(?:nofc|noeigencheck|eigencheck|skippt|ptonly|sc=|opt=|derivative=|firstonly)/.test(key)) seen.set(key, i);
        hasSublink ||= /^sub\s*link\s*=\s*[^=\s]/i.test(line);
      }
    }
    if (block) finish(false);
    checkCombinations(seen, job, geom, header, report);
    if (afirSearch.test(job) && !hasInteraction) {
      report("error", "Add Interaction が見つかりません", job + "では Options に Add Interaction、GAMMA、END を記述します。", routeLine);
    }
    if (header.get("link")?.toLowerCase() === "non-supported" && !hasSublink) {
      report("error", "sublink の指定がありません", "%link=non-supported では Options に sublink=実行するプログラム を指定します。", routeLine);
    }
    // Leave external and multi-state inputs opaque. For a single Gaussian
    // state, GauInpB is the documented way to append the general basis data.
    if (!header.has("link") && !seen.has("secondinput") && !seen.has("gauinpb") &&
      /\/\s*gen(?:ecp)?(?:\s|$)/i.test(lines[routeLine])) {
      report("warning", "Gen または GenECP に対する GauInpB がありません",
        "Gaussianに基底関数などの追加入力を渡す場合は、Options の GauInpB と END の間に記述してください。", routeLine);
    }
  }

  function check(text) {
    const issues = [];
    const report = (severity, title, detail, index) => {
      issues.push({severity, title, detail, line: index === undefined ? undefined : index + 1});
    };
    if (!text.trim()) {
      report("error", "入力が空です", "ファイルを読み込むか、入力テキストを貼り付けてください。");
      return issues;
    }

    // Keep the original input and line offsets intact. Normalise only for
    // recovery so e.g. one full-width digit doesn't hide other diagnostics.
    const lines = text.replace(/^\uFEFF/, "").split(/\r\n?|\n/).map((line, index) => {
      const fixed = line.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f\u200b-\u200f\u2060\ufeff]/g, "")
        .replace(/[\u00a0\u2028\u2029\u3000]/g, " ").replace(/[\u2212\u2010-\u2014]/g, "-")
        .replace(/[\uff01-\uff5e]/g, ch => String.fromCharCode(ch.charCodeAt(0) - 0xfee0));
      if (fixed !== line && !/^\s*%[^=]*$/.test(line)) {
        report("warning", "全角文字や特殊な記号・空白が含まれています",
          "半角の英数字・記号・空白を使い、不可視文字を取り除いてください。検査用にのみ文字を置き換えています。", index);
      }
      return fixed.trim();
    });
    const header = new Map();
    let i = 0;
    while (i < lines.length && (!lines[i] || lines[i].startsWith("%"))) {
      if (lines[i]) checkDirective(lines[i], i, header, report);
      i++;
    }
    let route = lines[i]?.match(/^#\s*([^/\s]+)(.*)$/);
    if (!route) {
      report("error", "GRRMのジョブ指定がありません", "# MIN/B3LYP/6-31G のように # に続けてジョブタイプを指定してください。", i < lines.length ? i : undefined);
      // Only recover a missing # for a recognizable job. Never infer a
      // calculation method from an unrelated document or an XYZ header.
      route = lines[i]?.match(/^([^/\s]+)(\s*\/.*)?$/);
      if (!route || !jobPattern.test(route[1].toUpperCase())) return issues;
    }
    const job = route[1].toUpperCase();
    const routeTail = (route[2] || "").trim();
    const jobKnown = jobPattern.test(job);
    if (!jobKnown) {
      const gaussianRoute = /^(?:[PNT]|OPT(?:[=(].*)?|SP|HF|[RU]HF|[RU]?B3LYP|[RU]?MP[234]|[RU]?PBE0|CCSD(?:\(T\))?)$/.test(job);
      report(gaussianRoute ? "error" : "warning",
        gaussianRoute ? "Gaussian形式のルート指定です" : "GRRMのジョブタイプを確認してください",
        "# の直後には MIN、SADDLE、SC-AFIR、LUP などのGRRMジョブタイプを指定します。", i);
    } else if (routeTail && (!/^\/\s*[^/\s]/.test(routeTail) || /\/$/.test(routeTail))) {
      report("error", "ジョブタイプの後の計算レベル指定を確認してください", "計算レベルは # MIN/B3LYP/6-31G のように / で区切ります。", i);
    } else if (!routeTail && !header.has("link") && job !== "RCMC") {
      report("warning", "計算レベルが指定されていません", "Gaussianを連携する場合はジョブタイプの後ろに /計算レベル を記述します。", i);
    }
    if (requiresInfile.has(job) && !header.has("infile")) {
      report("error", job + " に %infile がありません", "# より前に %infile=参照するジョブ名 を指定してください。", i);
    }

    const routeLine = i++;
    while (i < lines.length && !lines[i]) i++;
    const expectedCharge = i;
    let chargeMatch = lines[i]?.match(chargePattern);
    if (chargeMatch && i === routeLine + 1 && !header.has("link")) {
      report("warning", "ジョブ指定の直後に空行がありません", "GRRM17の基本書式では電荷・多重度の前に1行空けます。", i);
    }
    if (!chargeMatch && i < lines.length) {
      // A title card may be followed by the charge line. Diagnose it without using it as input.
      const titleLine = i;
      while (i < lines.length && lines[i] && !lines[i].startsWith("#") && !link1.test(lines[i]) &&
        !/^options?:?$/i.test(lines[i]) && !chargePattern.test(lines[i]) && !isOption(lines[i]) &&
        !/^[A-Za-z]{1,2}\s+\S+\s+\S+\s+\S+/.test(lines[i])) {
        if (lines[i].startsWith("%")) checkDirective(lines[i], i, null, report);
        i++;
      }
      while (i < lines.length && !lines[i]) i++;
      chargeMatch = lines[i]?.match(chargePattern);
      if (chargeMatch) {
        report("error", "電荷・多重度の前に余分な行があります",
          "GRRMではジョブ指定の後の空行に続けて電荷と多重度を書きます。Gaussianのタイトルカードは削除してください。", titleLine);
      }
    }
    if (!chargeMatch) {
      report("error", "電荷・スピン多重度を読み取れません", "ジョブ指定と空行の直後に 0 1 のように整数2つで記述してください。",
        expectedCharge < lines.length ? expectedCharge : routeLine);
      // Continue at unambiguous geometry / options without inventing a
      // charge or claiming a valid electron count for a malformed input.
      if (i < lines.length && !lines[i].startsWith("#")) {
        const geom = readGeometry(lines, i, job, report);
        checkOptions(lines, geom, job, header, routeLine, report);
      }
      return issues;
    }
    const chargeLine = i;
    const geom = readGeometry(lines, i + 1, job, report);
    // External backends can obtain charge and spin from their own input.
    const protons = jobKnown && job !== "RCMC" && !header.has("link") ? geom.protons : null;
    const spin = checkSpin(chargeMatch, chargeLine, protons, report);
    if (geom.complete && spin) {
      report("info", "座標ブロックを読み取りました",
        geom.atoms.length + " 原子、電荷 " + spin.charge + "、多重度 " + spin.multiplicity + " と読み取りました。", chargeLine);
    }
    checkOptions(lines, geom, job, header, routeLine, report);
    return issues;
  }

  if (typeof module === "object" && module.exports) {
    module.exports = check;
    return;
  }

  const fileInput = document.getElementById("grrm-input-file");
  const textInput = document.getElementById("grrm-input-text");
  const runButton = document.getElementById("grrm-check-run");
  const clearButton = document.getElementById("grrm-check-clear");
  const prevButton = document.getElementById("grrm-issue-prev");
  const nextButton = document.getElementById("grrm-issue-next");
  const status = document.getElementById("grrm-check-status");
  const results = document.getElementById("grrm-check-results");
  const samplePreview = document.getElementById("grrm-sample-preview");
  const sampleContent = document.getElementById("grrm-sample-content");
  const sampleLoad = document.getElementById("grrm-sample-load");
  const sampleClose = document.getElementById("grrm-sample-close");
  if (!runButton || !textInput) return;
  let activeSample = null;
  let inputVersion = 0;

  function hideResults() {
    results.replaceChildren();
    results.hidden = true;
    for (const button of [prevButton, nextButton]) {
      if (button) {
        button.hidden = true;
        button.onclick = null;
      }
    }
  }

  function replaceInput(value, message) {
    inputVersion++;
    runButton.disabled = false;
    textInput.value = value;
    hideResults();
    status.textContent = message;
  }

  for (const button of document.querySelectorAll("[data-grrm-sample]")) {
    button.addEventListener("click", () => {
      const template = document.getElementById("grrm-sample-" + button.dataset.grrmSample);
      activeSample?.setAttribute("aria-pressed", "false");
      activeSample = button;
      button.setAttribute("aria-pressed", "true");
      sampleContent.replaceChildren(template.content.cloneNode(true));
      samplePreview.hidden = false;
      status.textContent = button.textContent + "のサンプルを表示しました。";
    });
  }

  sampleClose?.addEventListener("click", () => {
    samplePreview.hidden = true;
    activeSample.setAttribute("aria-pressed", "false");
    activeSample.focus();
    activeSample = null;
    status.textContent = "サンプルを閉じました。";
  });

  sampleLoad?.addEventListener("click", () => {
    const sampleText = sampleContent.querySelector("code").textContent;
    if (textInput.value.trim() && textInput.value.trimEnd() !== sampleText &&
      !window.confirm("入力欄の内容をサンプルに置き換えますか？")) return;
    if (fileInput) fileInput.value = "";
    replaceInput(sampleText + "\n", activeSample.textContent + "のサンプルを入力欄に読み込みました。");
    textInput.focus();
  });

  function jumpToLine(line, offsets) {
    // Textarea values use LF, including files originally read as CRLF.
    const start = offsets[line - 1];
    const end = offsets[line] === undefined ? textInput.value.length : offsets[line] - 1;
    textInput.focus({preventScroll: true});
    textInput.setSelectionRange(start, end);
    const height = parseFloat(getComputedStyle(textInput).lineHeight);
    textInput.scrollTop = Math.max(0, (line - .5) * height - textInput.clientHeight / 2);
    textInput.scrollLeft = 0;
    textInput.scrollIntoView({block: "center"});
  }

  function show(issues) {
    results.replaceChildren();
    results.hidden = false;
    const labels = {error: "エラー候補", warning: "要確認", info: "情報"};
    const groups = {error: [], warning: [], info: []};
    for (const issue of issues) groups[issue.severity].push(issue);
    const offsets = [0], value = textInput.value;
    for (let i = value.indexOf("\n"); i !== -1; i = value.indexOf("\n", i + 1)) offsets.push(i + 1);
    const summary = document.createElement("div");
    summary.className = "check-summary tool-actions";
    summary.setAttribute("role", "group");
    summary.setAttribute("aria-label", "結果の絞り込み");
    const list = document.createElement("ul");
    list.className = "check-list";
    const more = document.createElement("button");
    more.className = "tool-button";
    more.type = "button";
    results.append(summary, list, more);

    // Large malformed files can have a diagnostic on every line.
    const pageSize = 50;
    let filtered, count, navigable, current;
    function visit(item, index = navigable.indexOf(item)) {
      jumpToLine(item.line, offsets);
      current = index;
      const position = current === -1 ? "" : "（" + (current + 1) + "/" + navigable.length + "件）";
      status.textContent = item.line + "行目" + position + "　" + item.title + "。" + item.detail;
    }
    function step(direction) {
      const length = navigable.length;
      if (!length) return;
      const index = current < 0 ? (direction > 0 ? 0 : length - 1) : (current + direction + length) % length;
      visit(navigable[index], index);
    }
    if (prevButton) prevButton.onclick = () => step(-1);
    if (nextButton) nextButton.onclick = () => step(1);
    function appendPage() {
      const fragment = document.createDocumentFragment();
      for (const item of filtered.slice(count, count + pageSize)) {
        const li = document.createElement("li");
        li.className = "check-item " + item.severity;
        const title = document.createElement("strong");
        title.textContent = labels[item.severity] + "　" + item.title;
        const detail = document.createElement("span");
        detail.textContent = item.detail;
        li.append(title, detail);
        if (item.line && offsets[item.line - 1] !== undefined) {
          const link = document.createElement("button");
          link.type = "button";
          link.className = "check-line";
          link.textContent = item.line + "行目を選択";
          link.addEventListener("click", () => visit(item));
          li.append(link);
        }
        fragment.append(li);
        count++;
      }
      list.append(fragment);
      more.hidden = count >= filtered.length;
      more.textContent = "次の" + Math.min(pageSize, filtered.length - count) + "件を表示（残り" + (filtered.length - count) + "件）";
    }
    more.addEventListener("click", appendPage);
    for (const items of Object.values(groups)) items.sort((a,b) => (a.line ?? Infinity) - (b.line ?? Infinity));
    const all = [...groups.error, ...groups.warning, ...groups.info];
    for (const [key, items] of Object.entries({all, ...groups})) {
      const button = document.createElement("button");
      button.type = "button";
      button.className = "tool-button";
      button.textContent = (labels[key] || "すべて") + " " + items.length + "件";
      button.disabled = !items.length;
      button.setAttribute("aria-pressed", String(key === "all"));
      button.addEventListener("click", () => {
        for (const other of summary.children) other.setAttribute("aria-pressed", String(other === button));
        filtered = items;
        // Navigation includes rows not yet displayed by the 50-item pager.
        navigable = items.filter(item => item.line && item.severity !== "info").sort((a,b) => a.line - b.line);
        current = -1;
        if (prevButton) prevButton.hidden = navigable.length < 2;
        if (nextButton) {
          nextButton.hidden = !navigable.length;
          nextButton.textContent = navigable.length === 1 ? "指摘行へ" : "次の指摘へ";
        }
        count = 0;
        list.replaceChildren();
        appendPage();
      });
      summary.append(button);
    }
    summary.firstElementChild.click();
    status.textContent = "チェック完了。エラー候補 " + groups.error.length + "件、要確認 " + groups.warning.length + "件。";
  }

  fileInput?.addEventListener("change", async () => {
    const file = fileInput.files?.[0];
    if (!file) return;
    const version = ++inputVersion;
    hideResults();
    runButton.disabled = true;
    status.textContent = file.name + " を読み込んでいます…";
    try {
      const value = await file.text();
      if (version !== inputVersion) return;
      replaceInput(value, file.name + " を読み込みました。内容はこの端末内で処理されます。");
    } catch {
      if (version === inputVersion) {
        fileInput.value = "";
        runButton.disabled = false;
        status.textContent = "ファイルを読み込めませんでした。";
      }
    }
  });
  textInput.addEventListener("input", () => {
    inputVersion++;
    const fromFile = fileInput?.files.length;
    if (fileInput) fileInput.value = "";
    if (!results.hidden || runButton.disabled || fromFile) {
      runButton.disabled = false;
      hideResults();
      status.textContent = "入力が変更されました。";
    }
  });
  runButton.addEventListener("click", () => show(check(textInput.value)));
  textInput.addEventListener("keydown", event => {
    if (event.key === "Enter" && (event.ctrlKey || event.metaKey) && !event.isComposing) {
      event.preventDefault();
      if (!event.repeat) runButton.click();
    }
  });
  clearButton?.addEventListener("click",()=>{
    if (fileInput) fileInput.value = "";
    replaceInput("", "入力をクリアしました。");
  });
})();
