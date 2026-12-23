// Which authority approves layouts and buildings where. The listing form shows
// only the ones that apply to the chosen city; the page shows the picked ones
// as badges ("NMRDA approved"). They are the lister's word, and the page says so.
import { CITIES, cityBySlug, placeOf, km } from "./geo.js";

// id, short name, full name, city, radius in km
const LOCAL = [
  ["nmrda", "NMRDA", "Nagpur Metropolitan Region Development Authority", "nagpur", 60], ["nit-nagpur", "NIT", "Nagpur Improvement Trust", "nagpur", 22], ["nmc-nagpur", "NMC", "Nagpur Municipal Corporation", "nagpur", 16],
  ["pmrda", "PMRDA", "Pune Metropolitan Region Development Authority", "pune", 70], ["pmc-pune", "PMC", "Pune Municipal Corporation", "pune", 20], ["pcmc", "PCMC", "Pimpri Chinchwad Municipal Corporation", "pimpri-chinchwad", 18],
  ["mmrda", "MMRDA", "Mumbai Metropolitan Region Development Authority", "mumbai", 75], ["bmc-mumbai", "BMC", "Brihanmumbai Municipal Corporation", "mumbai", 26], ["cidco", "CIDCO", "City and Industrial Development Corporation", "navi-mumbai", 30], ["tmc-thane", "TMC", "Thane Municipal Corporation", "thane", 14], ["sra", "SRA", "Slum Rehabilitation Authority", "mumbai", 35],
  ["nashik-mrda", "NMRDA Nashik", "Nashik Metropolitan Region Development Authority", "nashik", 45], ["csmrda", "CSMRDA", "Chhatrapati Sambhajinagar Metropolitan Region Development Authority", "aurangabad", 45],
  ["bda-blr", "BDA", "Bangalore Development Authority", "bangalore", 35], ["bmrda", "BMRDA", "Bangalore Metropolitan Region Development Authority", "bangalore", 75], ["bbmp", "BBMP", "Bruhat Bengaluru Mahanagara Palike", "bangalore", 25], ["biaapa", "BIAAPA", "Bangalore International Airport Area Planning Authority", "bangalore", 50], ["muda", "MUDA", "Mysuru Urban Development Authority", "mysuru", 30], ["hduda", "HDUDA", "Hubballi-Dharwad Urban Development Authority", "hubballi", 35], ["mangaluru-uda", "MUDA", "Mangaluru Urban Development Authority", "mangaluru", 25],
  ["hmda", "HMDA", "Hyderabad Metropolitan Development Authority", "hyderabad", 80], ["ghmc", "GHMC", "Greater Hyderabad Municipal Corporation", "hyderabad", 28], ["kuda", "KUDA", "Kakatiya Urban Development Authority", "warangal", 40],
  ["vmrda", "VMRDA", "Visakhapatnam Metropolitan Region Development Authority", "visakhapatnam", 80], ["apcrda", "APCRDA", "Andhra Pradesh Capital Region Development Authority", "vijayawada", 60], ["tuda", "TUDA", "Tirupati Urban Development Authority", "tirupati", 45],
  ["cmda", "CMDA", "Chennai Metropolitan Development Authority", "chennai", 70],
  ["auda", "AUDA", "Ahmedabad Urban Development Authority", "ahmedabad", 40], ["amc", "AMC", "Ahmedabad Municipal Corporation", "ahmedabad", 20], ["guda", "GUDA", "Gandhinagar Urban Development Authority", "gandhinagar", 22], ["suda", "SUDA", "Surat Urban Development Authority", "surat", 35], ["smc", "SMC", "Surat Municipal Corporation", "surat", 18], ["vuda", "VUDA", "Vadodara Urban Development Authority", "vadodara", 30], ["ruda", "RUDA", "Rajkot Urban Development Authority", "rajkot", 30],
  ["jda-jaipur", "JDA", "Jaipur Development Authority", "jaipur", 60], ["joda", "JoDA", "Jodhpur Development Authority", "jodhpur", 45], ["uda-udaipur", "UDA", "Udaipur Development Authority", "udaipur", 35], ["ada-ajmer", "ADA", "Ajmer Development Authority", "ajmer", 35], ["kda-kota", "KDA", "Kota Development Authority", "kota", 35],
  ["lda", "LDA", "Lucknow Development Authority", "lucknow", 45], ["kda", "KDA", "Kanpur Development Authority", "kanpur", 35], ["noida", "Noida Authority", "New Okhla Industrial Development Authority", "noida", 22], ["gnida", "GNIDA", "Greater Noida Industrial Development Authority", "greater-noida", 25], ["yeida", "YEIDA", "Yamuna Expressway Industrial Development Authority", "greater-noida", 60], ["gda-ghaziabad", "GDA", "Ghaziabad Development Authority", "ghaziabad", 25], ["ada-agra", "ADA", "Agra Development Authority", "agra", 35], ["pda-prayagraj", "PDA", "Prayagraj Development Authority", "prayagraj", 35], ["vda", "VDA", "Varanasi Development Authority", "varanasi", 35], ["mda-meerut", "MDA", "Meerut Development Authority", "meerut", 30], ["bda-bareilly", "BDA", "Bareilly Development Authority", "bareilly", 30], ["gda-gorakhpur", "GDA", "Gorakhpur Development Authority", "gorakhpur", 30], ["ayda", "ADA", "Ayodhya Development Authority", "ayodhya", 30],
  ["dda", "DDA", "Delhi Development Authority", "delhi", 40], ["mcd", "MCD", "Municipal Corporation of Delhi", "delhi", 40],
  ["gmda-gurugram", "GMDA", "Gurugram Metropolitan Development Authority", "gurugram", 30], ["fmda", "FMDA", "Faridabad Metropolitan Development Authority", "faridabad", 25],
  ["gmada", "GMADA", "Greater Mohali Area Development Authority", "mohali", 30], ["glada", "GLADA", "Greater Ludhiana Area Development Authority", "ludhiana", 35], ["ada-amritsar", "ADA", "Amritsar Development Authority", "amritsar", 35], ["jda-jalandhar", "JDA", "Jalandhar Development Authority", "jalandhar", 30], ["chb", "CHB", "Chandigarh Housing Board", "chandigarh", 14],
  ["bda-bhopal", "BDA", "Bhopal Development Authority", "bhopal", 35], ["ida", "IDA", "Indore Development Authority", "indore", 35], ["jda-jabalpur", "JDA", "Jabalpur Development Authority", "jabalpur", 30], ["gda-gwalior", "GDA", "Gwalior Development Authority", "gwalior", 30], ["uda-ujjain", "UDA", "Ujjain Development Authority", "ujjain", 25],
  ["rda", "RDA", "Raipur Development Authority", "raipur", 30], ["rrda", "RRDA", "Ranchi Regional Development Authority", "ranchi", 35],
  ["bda-bbsr", "BDA", "Bhubaneswar Development Authority", "bhubaneswar", 40], ["cda", "CDA", "Cuttack Development Authority", "cuttack", 25],
  ["kmda", "KMDA", "Kolkata Metropolitan Development Authority", "kolkata", 55], ["kmc", "KMC", "Kolkata Municipal Corporation", "kolkata", 18], ["nkda", "NKDA", "New Town Kolkata Development Authority", "kolkata", 20], ["sjda", "SJDA", "Siliguri Jalpaiguri Development Authority", "siliguri", 40],
  ["gmda-guwahati", "GMDA", "Guwahati Metropolitan Development Authority", "guwahati", 30], ["gcda", "GCDA", "Greater Cochin Development Authority", "kochi", 30], ["mdda", "MDDA", "Mussoorie Dehradun Development Authority", "dehradun", 35], ["hrda", "HRDA", "Haridwar-Roorkee Development Authority", "haridwar", 40], ["jda-jammu", "JDA", "Jammu Development Authority", "jammu", 30],
];
const AT = LOCAL.map(([id, short, name, city, radius]) => { const c = cityBySlug(city); if (!c) throw new Error(`approvals: unknown city ${city}`); return { id, short, name, lat: c.lat, lon: c.lon, state: c.state, radius }; });

// [short, full] planning bodies that work across the whole state.
const STATE = {
  Maharashtra: [["mhada", "MHADA", "Maharashtra Housing and Area Development Authority"], ["tp-mh", "Town Planning", "Directorate of Town Planning, Maharashtra"]],
  "Tamil Nadu": [["dtcp-tn", "DTCP", "Directorate of Town and Country Planning, Tamil Nadu"], ["tnhb", "TNHB", "Tamil Nadu Housing Board"]],
  Telangana: [["dtcp-tg", "DTCP", "Directorate of Town and Country Planning, Telangana"]], "Andhra Pradesh": [["dtcp-ap", "DTCP", "Directorate of Town and Country Planning, Andhra Pradesh"]],
  Karnataka: [["dtcp-ka", "DTCP", "Directorate of Town and Country Planning, Karnataka"], ["khb", "KHB", "Karnataka Housing Board"]],
  "Uttar Pradesh": [["upavp", "UPAVP", "Uttar Pradesh Awas Evam Vikas Parishad"]], Haryana: [["dtcp-hr", "DTCP", "Directorate of Town and Country Planning, Haryana"], ["hsvp", "HSVP", "Haryana Shehri Vikas Pradhikaran"]],
  Punjab: [["puda", "PUDA", "Punjab Urban Planning and Development Authority"]], Rajasthan: [["rhb", "RHB", "Rajasthan Housing Board"]], Gujarat: [["ghb", "GHB", "Gujarat Housing Board"]],
  "Madhya Pradesh": [["tncp-mp", "T&CP", "Directorate of Town and Country Planning, Madhya Pradesh"]], Chhattisgarh: [["tncp-cg", "T&CP", "Directorate of Town and Country Planning, Chhattisgarh"]],
};
const ANYWHERE = [["municipal", "Municipal", "City municipal corporation or council"], ["tcp", "T&CP", "Town and Country Planning department"], ["na", "NA order", "Non-agricultural (NA) land order"], ["bank", "Bank loan", "Project or property approved by banks for home loans"]];
const ALL = new Map([...AT, ...[...Object.values(STATE).flat(), ...ANYWHERE].map(([id, short, name]) => ({ id, short, name }))].map((a) => [a.id, a]));

const RERA = {
  Maharashtra: "MahaRERA", Karnataka: "K-RERA", "Tamil Nadu": "TNRERA", Telangana: "TG RERA", "Andhra Pradesh": "AP RERA", Gujarat: "GujRERA", Rajasthan: "Rajasthan RERA", "Uttar Pradesh": "UP RERA", Delhi: "Delhi RERA",
  Haryana: "HRERA", Punjab: "Punjab RERA", Chandigarh: "Chandigarh RERA", "Madhya Pradesh": "MP RERA", Chhattisgarh: "CG RERA", Bihar: "Bihar RERA", Jharkhand: "JHARERA", Odisha: "ORERA", "West Bengal": "WBRERA", Kerala: "Kerala RERA", Uttarakhand: "UKRERA", Goa: "Goa RERA", "Himachal Pradesh": "HP RERA", Assam: "Assam RERA",
};
export const reraName = (state) => RERA[state] || "RERA";
const view = ({ id, short, name }) => ({ id, short, name });

export function approvalsFor(cityName, stateName = "") {
  const c = placeOf(cityName, stateName);
  const state = c?.state || stateName;
  const local = c ? AT.filter((a) => a.state === c.state && km(a.lat, a.lon, c.lat, c.lon) <= a.radius) : [];
  const own = STATE[state] || [];
  const any = ANYWHERE.filter(([id]) => (id !== "municipal" || !local.some((a) => /Municipal|Palike/.test(a.name))) && (id !== "tcp" || !own.some(([k]) => /^(dtcp|tncp|tp)-/.test(k))));
  return { city: c?.name || String(cityName || ""), state, rera: reraName(state), options: [...local, ...[...own, ...any].map(([id]) => ALL.get(id))].map(view) };
}

export const cleanApprovals = (list) => [...new Set((Array.isArray(list) ? list : []).map(String).filter((id) => ALL.has(id)))].slice(0, 12);
export function readApprovals(json) {
  try { return cleanApprovals(JSON.parse(json || "[]")).map((id) => view(ALL.get(id))); } catch { return []; }
}
export { CITIES };
