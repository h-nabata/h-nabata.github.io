const assert = require("node:assert/strict");
const {readFileSync} = require("node:fs");
const path = require("node:path");
const {test} = require("node:test");
const check = require("../assets/grrm-input-check.js");
const samples = require("../_data/grrm_input_samples.json");

const water = "O 0 0 0\nH .758 0 .504\nH -.758 0 .504";
const input = (route, geometry = water) => route + "\n\n0 1\n" + geometry;
const problems = text => check(text).filter(issue => issue.severity !== "info");

test("sample templates encode line separators for GitHub Pages", () => {
  const page = readFileSync(path.join(__dirname, "../grrm-input-check.html"), "utf8");
  // GitHub Pages stripped the literal newlines emitted between sample lines.
  assert.match(page, /<code>[^<]*\{% unless forloop\.last %\}&#10;\{% endunless %\}[^<]*<\/code>/);
});

test("all published GRRM samples read their geometry without warnings", () => {
  assert.ok(samples.length > 1);
  for (const sample of samples) {
    const issues = check(sample.lines.join("\n"));
    assert.deepEqual(issues.filter(issue => issue.severity !== "info"), [], sample.label);
    assert.ok(issues.some(issue => issue.title === "座標ブロックを読み取りました"), sample.label);
  }
});

test("GRRM MIN accepts Cartesian geometry with no title and Gaussian settings in Options", () => {
  const text = input("# MIN/B3LYP/6-31G(d)") + "\nOptions\nGauMem=200\nGauProc=4";
  assert.deepEqual(problems("\uFEFF" + text.replaceAll("\n", "\r\n")), []);
  assert.deepEqual(problems(input("#MIN/B3LYP/6-31G(d)")), []);
});

test("Gaussian route, title card, Link 0 directives and Link1 get line-specific diagnostics", () => {
  const text = "%chk=water.chk\n%Mem=1GB\n%NProcShared=4\n#p B3LYP/6-31G(d) Opt\n\nWater optimization\n\n0 1\n" + water + "\n\n--Link1--";
  const issues = problems(text);
  assert.deepEqual(issues.map(issue => issue.line), [1, 2, 3, 4, 6, 13]);
  assert.ok(issues.every(issue => issue.severity === "error"));
  assert.match(issues[0].detail, /MO GUESS/);
  assert.match(issues[1].detail, /GauMem/);
  assert.match(issues[2].detail, /GauProc/);
  assert.match(issues[4].detail, /タイトルカード/);
  assert.match(issues[5].title, /--Link1--/);
});

test("GRRM % directives are accepted in the preamble and checked for value and placement", () => {
  const lup = "% water path\n%InFile = previous_PT0.log\n%link=siesta-3.1\n" + input("# LUP");
  assert.deepEqual(problems(lup), []);
  assert.deepEqual(problems(lup.replace("\n\n0 1", "\n0 1")), []);
  assert.match(problems(input("# LUP/B3LYP/6-31G"))[0].title, /%infile がありません/);
  assert.match(problems(lup.replace("previous_PT0.log", ""))[0].title, /%infile に値が必要/);
  assert.ok(problems(lup + "\nOptions\n%link=orca").some(issue => issue.line === 11 && /%link の位置/.test(issue.title)));
  assert.ok(problems(lup + "\nOptions\n%chk=wrong.chk").some(issue => /GaussianのLink 0/.test(issue.title)));
});

test("GRRM external interfaces accept method-free routes and require sublink for non-supported", () => {
  const text = "%link=non-supported\n" + input("# MIN") + "\nOptions\nNoFC\nsub link = ./grrm2xtb";
  assert.deepEqual(problems(text), []);
  assert.match(problems(text.replace(/\nsub link.*/, ""))[0].title, /sublink の指定がありません/);
  assert.deepEqual(problems("%link=gamess\n" + input("# MIN") + "\nOptions\nGmsProc=8"), []);
  const molpro = "%link=molpro2006\n" + input("# MIN") + "\nOptions\nMolpro Input\n{HF;}\nEND" +
    "\nStable=Opt\nBASIS=6-31G\n\n{HF;}\nEND";
  assert.deepEqual(problems(molpro), []);
});

test("AFIR diagnoses its own END and GAMMA while ignoring embedded program inputs", () => {
  const prefix = input("# SC-AFIR2/B3LYP/GenECP") + "\nOptions\n";
  const gauInput = "GauInpB\nO 0\n6-31G\n****\n\nH 0\nLANL2DZ\nEND";
  const interaction = "Add Interaction\nTarget = 1-2,3\nGAMMA = 100 set 0\nEND";
  assert.deepEqual(problems(prefix + interaction + "\n" + gauInput), []);
  assert.match(problems(prefix + interaction.replace(/\nEND$/, "") + "\n" + gauInput)[0].title, /Add Interaction の END/);
  assert.match(problems(prefix + gauInput)[0].title, /Add Interaction が見つかりません/);
  assert.match(problems(prefix + interaction.replace("set 0", "set -1"))[0].title, /GAMMA に負の値/);
  assert.match(problems(prefix + interaction.replace("100 set 0", "1.5bad"))[0].title, /GAMMA の値を読み取れません/);
  assert.match(problems(prefix + interaction.replace("GAMMA", "GANMA"))[0].title, /GAMMA の綴り/);
  const second = "\nSecond Input\nB3LYP/6-31G* TD(Singlets,Root=1)\n0 1\nEND";
  assert.deepEqual(problems(prefix + interaction + second), []);
});

test("part labels, frozen atoms, external atoms and TV vectors preserve atom references", () => {
  const geom = "O 0 0 0 H\nExternal Atoms\nH .7 0 0 L H 1\nFrozenAtoms\nH 0 .7 0 L\nTV 10 0 0";
  const text = input("# MC-AFIR/B3LYP/6-31G", geom) +
    "\nOptions\nNSample = 4\nAdd Interaction\nFragm.1 = 1-2,3\nFragm.2 = 2\n1 2\nGAMMA = 1D2\nEND" +
    "\nPriority Path\n1 3 plus\nEND";
  assert.deepEqual(problems(text), []);
  const invalid = problems(text.replace("1-2,3", "1-2,4").replace("1 3 plus", "1 4 plus"));
  assert.deepEqual(invalid.map(issue => issue.title), ["Fragm. の原子番号が範囲外です", "Priority Path の原子番号が範囲外です"]);
});

test("double-ended jobs compare endpoint atom order and do not require GAMMA", () => {
  const text = input("# DS-AFIR/B3LYP/6-31G", water + "\nReactant\n" + water);
  assert.deepEqual(problems(text), []);
  assert.match(problems(input("# DS-AFIR/B3LYP/6-31G"))[0].title, /Reactant の座標がありません/);
  assert.match(problems(text.replace("Reactant\nO", "Reactant\nH"))[0].title, /Reactant の原子数または元素順序/);
});

test("geometry, charge and multiplicity diagnostics respect section boundaries", () => {
  assert.match(problems("# MIN/HF/STO-3G\n\n0 2\nH 0 0 0\nH 0 0 1")[0].title, /偶奇/);
  assert.deepEqual(problems("# MIN/HF/STO-3G\n\n0 2\nH 0 0 0"), []);
  assert.deepEqual(problems("# MIN/HF/STO-3G\n\n1 1\nH 0 0 0"), []);
  assert.match(problems("# MIN/HF/STO-3G\n\n0 0\nH 0 0 0")[0].title, /多重度が不正/);
  assert.match(problems(input("# MIN/HF/STO-3G", "O\nH 1 .96\nH 1 .96 2 104.5"))[0].detail, /Z-matrix/);
  assert.match(problems(input("# MIN/HF/STO-3G") + "\n\nOptions\nGauProc=4")[0].title, /座標とOptionsの間に空行/);
  assert.match(problems(input("# MIN/HF/STO-3G") + "\nGauProc=4")[0].title, /Options 行がありません/);
  assert.match(problems(input("# MIN/HF/STO-3G") + "\nOptions\nGauProc=0")[0].title, /GauProc の値/);
});

const options = (settings, route = "# MIN/HF", geometry = water) =>
  input(route, geometry) + "\nOptions\n" + settings;
const interaction = body => options("Add Interaction\n" + body + "\nEND");

test("manual AFIR pairs use fragment IDs, support negative forces, and resolve within each block", () => {
  const body = "Fragm.1=1\nFragm.2 = 1,2\nFragm.3 = 3\nFragm.4 = 3\n1 2\n2 3 -\n1 3 5D1\nGAMMA = 200 set 100";
  // Unused fragments and atoms shared between fragments are both legal.
  assert.deepEqual(problems(interaction(body)), []);
  const text = interaction(body) + "\nAdd Interaction\nFragm.1=1\n1 3\nGAMMA=100\nEND";
  const [missing] = problems(text);
  assert.equal(missing.line, 20);
  assert.match(missing.detail, /Fragm\.3/);
  assert.equal(missing.severity, "error");
  assert.match(problems(interaction(body.replace("1 2\n", "2 2\n")))[0].title, /同じフラグメント/);
  assert.match(problems(interaction(body.replace("Fragm.2", "Fragm.1")))[0].title, /Fragm\.1 が重複/);
  assert.match(problems(interaction("Fragm.1=1\nFragm.2=2\nGAMMA=30"))[0].title, /フラグメント対がありません/);
  assert.match(problems(interaction("Fragm.0=1\nGAMMA=30"))[0].title, /番号または書式/);
  assert.match(problems(interaction("1 2 bad\nGAMMA=30"))[0].title, /フラグメント対の書式/);
  assert.deepEqual(problems(options("AddInteraction\nGAMMA=10\nEND", "# SC-AFIR/HF")), []);
});

test("malformed charge lines preserve later independent diagnostics without a fictitious charge", () => {
  const text = options("Add Interaction\nFragm.1=1\n1 2\nGAMMA=-20\nEND\nNFault=0", "# MC-AFIR/HF");
  const issues = check(text.replace("0 1\n", "x 1\n"));
  assert.deepEqual(issues.map(x => x.line).sort((a, b) => a - b), [3, 10, 11, 13]);
  assert.ok(issues.every(x => x.severity !== "info"));
  assert.ok(issues.some(x => /電荷/.test(x.title) && x.line === 3));
  assert.ok(issues.some(x => /NFault/.test(x.title) && x.line === 13));
  assert.ok(problems(text.replace("0 1\n", "")).some(x => /未定義/.test(x.title) && x.line === 9));
  assert.ok(problems(text.replace("0 1\n", "0 1.5\n").replace("Fragm.1=1", "Fragm.1=4"))
    .some(x => /範囲外/.test(x.title) && x.line === 9));
});

test("check atom list syntax, overlapping intervals, and huge references without expanding them", () => {
  const sc = value => options("AddInteraction\nTarget=" + value + "\nGamma=1\nEND", "# SC-AFIR/HF");
  for (const value of ["1-2, 3", "1 - 2  3", "3,2,1"]) assert.deepEqual(problems(sc(value)), [], value);
  for (const value of ["", "1,", ",1", "1,,2", "1 --", "1-2,NaN", "0", "2-1", "1-9007199254740992", "1-2,2-3"]) {
    const [issue] = problems(sc(value));
    assert.equal(issue?.line, 9, value);
    assert.match(issue.title, /Target/);
  }
  const extra = "AddUniversalForce(InterOnly)=-20\nUniversalForceTarget=1,2\nUniversalForceTarget=3";
  assert.deepEqual(problems(sc("1-3") + "\n" + extra), []);
  assert.match(problems(sc("1-3") + "\nUniversalForceTarget=")[0].title, /読み取れません/);
  assert.match(problems(sc("1-3") + "\nPriority Path\n1 1 plus\nEND")[0].title, /重複/);
  assert.match(problems(sc("1-3") + "\nPriority Path\n1 3 wrong\nEND")[0].title, /書式/);
});

test("check option values without misreading flags, repeatable options, or external data", () => {
  assert.deepEqual(problems(options("NOFC\nSaddleFC\nDownFC=-1\nMaxOPTCYCL=0\nOpt=Tight\nOpt=Cartesian\n" +
    "RandBox-X=-2 2\nSC-HighLimit=-1 -2 -3\nNumDiffE=1D-3\nPressure=1.0\nShiftE=-20\n" +
    "GauInpB\n\nGauProc=0\nFragm.1=999\n--Link1--\nEND\nNewVersionOption=Auto")), []);
  for (const setting of ["GauProc 4", "GauMem=200MB", "GmsProc=-1", "SiestaProc=1.5", "NFault=0",
    "NSample=", "MaxIRCStep=2.0", "DownFC=-2", "MaxStepSize=Infinity", "NumDiffF=0", "TimeScale=0",
    "Temperature=-1", "Pressure=0", "RandBox-Y=2 -2", "SC-HighLimit=1 2", "StructCheckThreshold=1 2 3 4",
    "SIML_Temperature=300 400 500 600", "Hessian Guess=", "MO Guess= ", "OptX=(Conical,Seam)",
    "MicroIt=(NoCoupling,CoupleDist=10)"]) {
    assert.equal(problems(options(setting))[0]?.line, 8, setting);
  }
  const duplicate = problems(options("GauProc=1\ngauproc = 2"));
  assert.equal(duplicate[0].line, 9);
  assert.match(duplicate[0].detail, /8行目/);
  assert.match(problems(options("EigenCheck\nNoEigenCheck"))[0].title, /競合/);
  assert.match(problems(options("Opt=Tight\nOpt=VeryLoose"))[0].title, /競合/);
  assert.match(problems(options("ModelF"))[0].title, /Second Input/);
  assert.deepEqual(problems(options("ModelF\nSecond Input\nUB3LYP/6-31G\n0 3\nEND")), []);
  assert.match(problems(input("# MIN/B3LYP/GenECP"))[0].title, /GauInpB/);
  assert.deepEqual(problems(options("GauInpB\nO H 0\n6-31G\n****\nEND", "# MIN/B3LYP/Gen")), []);
  assert.match(problems(input("# MIN/HF") + "\nMO Guess=test.chk")[0].title, /Options 行がありません/);
});

test("do not validate zero-based, file-dependent EQ references against the atom count", () => {
  const route = "%infile=old\n# RCMC";
  assert.deepEqual(problems(options("TimeScale=1D-3\nSiml_temperature=250 300 350\nSIML_InitEQs=0-4,6,9", route)), []);
  assert.match(problems(options("SIML_InitEQs=3-0", route))[0].title, /EQ番号/);
  assert.match(problems(options("EQ-Selection=0-2,2"))[0].title, /重複/);
});

test("coincident atoms, independent TV vectors and random parts are distinguished", () => {
  const tv = "\nTV 2 0 0\nTV 1 2 0";
  assert.deepEqual(problems(input("# MIN/HF", water + tv)), []);
  for (const v of ["0 0 0", "4 0 0", "2 4 0"]) {
    const issue = problems(input("# MIN/HF", water + tv + "\nTV " + v))[0];
    assert.match(issue.title, /TV/);
    assert.equal(issue.line, 9);
  }
  const atoms = "H 0 0 0\nH -0.0 0 0";
  const overlap = problems(input("# MIN/HF", atoms))[0];
  assert.equal(overlap.line, 5);
  assert.match(overlap.detail, /4行目/);
  const mc = "Add Interaction\nFragm.1=1\nFragm.2=2\n1 2\nGAMMA=100\nEND\nNSample=2";
  assert.deepEqual(problems(options(mc, "# MC-AFIR/HF", "H 0 0 0 1\nH 0 0 0 2")), []);
  assert.match(problems(options(mc, "# MC-AFIR/HF", "H 0 0 0 -1\nH 0 1 0 2"))[0].title, /区分番号/);
  assert.match(problems(options("Opt=Fragment"))[0].title, /分子区分/);
});

test("double-ended inputs distinguish active, external, frozen, and endpoint atom rows", () => {
  const geometry = "O 0 0 0\nExternal Atoms\nH 0 1 0\nReactant\nO 0 0 0\nH 1 0 0\nFrozen Atoms\nH 0 -1 0";
  const text = options("Atom Mass\n15.9949\nGauProc=2", "# DS-AFIR/HF", geometry);
  assert.deepEqual(problems(text), []);
  assert.match(problems(text.replace("15.9949", "16\n1"))[0].title, /行数/);
  assert.match(problems(text.replace("15.9949", "-1"))[0].title, /ATOM MASS の値/);
  const wrong = problems(text.replace("Reactant\nO", "Reactant\nC"))[0];
  assert.equal(wrong.line, 8);
  assert.match(wrong.detail, /O.+C/);
  assert.match(problems(text.replace("External Atoms", "Frozen Atoms"))[0].title, /Frozen Atoms の位置/);
});

test("detect Unicode copy errors, bad separators and misplaced block contents on their original lines", () => {
  const text = options("GauProc=２\nGauMem=1\u200b0").replace("-.758", "−.758").replaceAll("\n", "\r\n");
  assert.deepEqual(problems("\ufeff" + text).map(x => x.line), [6, 8, 9]);
  assert.match(problems(input("# MIN//HF"))[0].title, /計算レベル/);
  assert.match(problems(input("# MIN/HF").replace("\n\n", "\n"))[0].title, /空行/);
  assert.match(problems(options("GauMem=1").replace("Options", "Option"))[0].title, /綴り/);
  assert.match(problems(options("Options"))[0].title, /Options が重複/);
  assert.match(problems(options("H 0 0 2"))[0].title, /座標/);
  assert.match(problems(options("Fragm.1=1"))[0].title, /外/);
  assert.match(problems(options("Target=2"))[0].title, /位置/);
  assert.match(problems(options("END"))[0].title, /END/);
  assert.match(problems(interaction("GAMMA=100\nGAMMA=50"))[0].title, /重複/);
  assert.match(problems(interaction("GAMMA=50 set 100"))[0].title, /初期値/);
});

test("recover a missing # only for known jobs, and suggest likely assignment typos", () => {
  const text = options("GauPrc=3\nNSampel=2\nNFault=0\nGauMmem=64\nUnknownExtension=2", "MIN/HF");
  const issues = problems(text);
  assert.deepEqual(issues.map(i=>i.line), [1,8,9,10,11]);
  for(const [i, name] of [[1,"GauProc"],[2,"NSample"],[4,"GauMem"]]) assert.ok(issues[i].detail.includes(name));
  assert.deepEqual(problems("2\ntitle\nH 0 0 0\nH 1 0 0").map(i=>i.line),[1]);
  assert.deepEqual(problems(options("GauInpB\nGauPrc=2\nEND\nRTemperature=300")),[]);
});

test("Second Input checks the second state separately and recovers a missing terminator", () => {
  const second = body => options("OptX(Seam)\nSecond Input\n" + body + "\nEND");
  assert.deepEqual(problems(second("B3LYP/6-31G* TD(Singlets,Root=1)\n0 1")), []);
  assert.deepEqual(problems(second("UB3LYP/6-31G*\n0 3")), []);
  assert.deepEqual(problems(second("UB3LYP/6-31G*\n1 2")), []);
  assert.match(problems(second("0 3"))[0].title, /計算方法/);
  assert.match(problems(second("UB3LYP/6-31G*"))[0].title, /電荷/);
  for (const spin of ["0 0", "0 -1", "0 2", "x 1", "0 1.5", "0 13", "11 1"]) {
    const [issue] = problems(second("UB3LYP/6-31G*\n" + spin));
    assert.equal(issue.line, 11, spin);
    assert.match(issue.title, /第2状態/);
  }
  const recovery = problems(options("ModelF\nSecond Input\nHF/STO-3G\n0 3\nGauProc=0"));
  assert.deepEqual(recovery.map(x => x.line), [9, 12]);
  assert.match(recovery[0].title, /END/);
  assert.match(recovery[1].title, /GauProc/);
  // Native input sections for non-Gaussian backends have their own grammar.
  assert.deepEqual(problems(options("OptX\nSecond Input\n{HF;}\nGauProc=0\nEND", "%link=molpro2006\n# MIN")), []);
});

test("SC-AFIR stopping conditions and FirstOnly partition numbers are consistent", () => {
  const sc = body => problems(options("Add Interaction\nGAMMA=100\nEND\n" + body, "# SC-AFIR2/HF"));
  assert.deepEqual(sc("SCGO_NLowest=24\nSCGO_PLatest=120\nSC=PathPara-3/3\nFirstOnly"), []);
  assert.deepEqual(sc("SCGO_mLatest=10\nSCGO_nLowest=3\nFirstOnly\nSC = PathPara - 1 / 3"), []);
  for (const setting of ["SCGO_nLowest=3", "SCGO_mLatest=20", "SCGO_pLatest=4"]) {
    assert.match(sc(setting)[0].title, /停止条件/);
  }
  for (const setting of ["SC=PathPara-0/4", "SC=PathPara-2/1", "SC=PathPara-4/0", "SC=PathPara-2/x"]) {
    assert.match(sc(setting + "\nFirstOnly")[0].title, /分割/);
  }
  assert.match(sc("SC=PathPara-1/2")[0].title, /FirstOnly/);
});

test("Read Part-n refers to geometry parts independently of artificial force fragments", () => {
  const mc = body => problems(options("Add Interaction\nFragm.1=1\nFragm.2=2\n1 2\nGAMMA=50\nEND\n" + body,
    "# MC-AFIR/HF", "H 0 0 0 1\nH 0 0 0 3"));
  assert.deepEqual(mc("Read Part-1 = h_EQ_list.log\nReadPart-3 = H2.log"), []);
  assert.match(mc("Read Part-2 = m.log")[0].title, /初期座標/);
  assert.match(mc("Read Part-1 = ")[0].title, /ファイル名/);
  assert.match(mc("Read Part-3 = m.log\nReadPart-03 = n.log")[0].title, /重複/);
});

test("validate named suboptions and physical thresholds while retaining extension flags", () => {
  const second = "\nSecond Input\nHF/STO-3G\n0 3\nEND";
  for (const setting of ["OptX=(Seam,ModelParam=30, MaxGap=1D-3)", "ModelF(Smooth, Lower)", "ModelF",
    "MicroIt=(MMOnly, CoupleDist=100)", "NoBondRearrange", "Symmetry number=2", "MatchDecScale=1.5"]) {
    assert.deepEqual(problems(options(setting + second)), [], setting);
  }
  for (const setting of ["OptX=(Seam,MaxGap=-1)", "OptX=(Seam,MaxGap=)", "OptX=(Seam,)", "OptX=(Seam",
    "ModelF=(ModelParam=NaN)", "ModelF=", "MicroIt=(CoupleDist=1.5)", "NoBondRearrange=-1", "MatchDecScale=0",
    "UpFC=1.5", "UpDC=-1", "DownDC=bad", "Symmetry number=0"]) {
    assert.equal(problems(options(setting + second))[0]?.line, 8, setting);
  }
  for (const settings of ["Opt=Loose\nOpt=VeryLoose", "Derivative=Energy\nDerivative=Force"]) {
    assert.match(problems(options(settings))[0].title, /競合/);
  }
});
