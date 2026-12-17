function setupIndustryList({ items, filter, render, unit }) {
  const get = (id) => document.getElementById(id);
  let page = 1;
  function update(next) {
    const rows = filter(items, get("ir-industry").value, get("ir-q").value.trim());
    const size = Number(get("ir-size").value) || items.length || 1;
    const pages = Math.max(1, Math.ceil(rows.length / size));
    page = Math.max(1, Math.min(next, pages));
    get("ir-count").textContent = rows.length + " " + unit;
    get("ir-page").textContent = page + " / " + pages;
    get("ir-prev").disabled = page === 1;
    get("ir-next").disabled = page === pages;
    render(rows.slice((page - 1) * size, page * size));
    get("ir-results").scrollTop = 0;
  }
  get("ir-q").oninput = get("ir-industry").onchange = get("ir-size").onchange = () => update(1);
  get("ir-prev").onclick = () => update(page - 1);
  get("ir-next").onclick = () => update(page + 1);
  update(1);
  get("ir-list").hidden = false;
}
