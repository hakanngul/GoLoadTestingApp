function t(e){return e.id==="local"||e.addr==="in-process"}function n(e){return e.filter(r=>!t(r))}function i(e){return n(e).filter(r=>r.state==="idle").length}export{i as a,t as i,n as r};
