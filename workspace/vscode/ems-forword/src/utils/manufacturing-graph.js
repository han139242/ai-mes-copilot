const stageByRole = { product: 0, material: 1, process: 2, instruction: 3, quality: 3, station: 4, exception: 4 };
const roleLimits = { material: 3, process: 2, instruction: 1, quality: 1, station: 1, exception: 1 };
const reviewRoles = ['current', 'candidate', 'affected', 'excluded'];

// Short aliases for the published teaching vocabulary. The numbered node must
// still have this wording in a published excerpt or its own graph description.
const teachingNames = {
  L100: [['基础调光台灯', /基础调光台灯/]],
  L200: [['双通道台灯', /双通道(?:演示)?台灯/]],
  'DRV-07': [['基础调光驱动板', /基础调光驱动板/], ['驱动板', /驱动板/]],
  'DRV-08': [['候选驱动板', /候选(?:替代)?驱动板|候选替代板|DRV-08.{0,8}候选变更/]],
  'DRV-09': [['双通道驱动板', /双通道驱动板/], ['驱动板', /驱动板/]],
  'LED-10': [['基础灯板', /基础灯板/], ['灯板', /灯板/]],
  'LED-20': [['双通道灯板', /双通道灯板/], ['灯板', /灯板/]],
  'ADP-12': [['电源适配器', /电源适配器/], ['适配器', /适配器/]],
  'ADP-24': [['双通道电源适配器', /双通道电源适配器/], ['电源适配器', /电源适配器/]],
  'MAT-BASE-10': [['台灯底座', /台灯底座/], ['底座', /底座/]],
  'MAT-BOX-10': [['演示包装盒', /演示包装盒/], ['包装盒', /包装盒/]],
  'PROC-DIM': [['调光装配工序', /调光装配工序/], ['装配工序', /装配工序/]],
  'PROC-WIRE': [['接线工序', /接线工序/]],
  'PROC-PACK': [['包装工序', /包装工序/]],
  'PROC-L2': [['双通道装配工序', /双通道(?:台灯)?装配|双通道.{0,18}装配工序/], ['装配工序', /装配工序/]],
  'QC-DIM-01': [['调光检验规范', /调光检验(?:教学)?规范|调光检验依据/], ['检验标准', /检验标准/]],
  'QC-L2-02': [['双通道检验规范', /双通道检验/], ['检验规范', /检验规范/]],
  'SOP-DIM-01': [['调光装配指引', /调光装配指引|调光装配.{0,36}指引|调光装配.{0,36}SOP-DIM-01|PROC-DIM的教学指引/], ['作业指引', /指引/]],
  'RIG-21': [['调光检验工位', /调光检验.{0,6}工位/], ['检验工位', /检验工位|测试工位/]],
  'RIG-22': [['双通道工位', /双通道.{0,5}工位/], ['检验工位', /检验工位|测试工位/]],
  'FLICKER-31': [['持续闪烁异常', /持续闪烁/], ['闪烁异常', /闪烁/]],
  'ERR-CH-02': [['双通道响应异常', /两个通道响应不一致/]],
  'ECO-L100-02': [['驱动板变更', /驱动板变更|驱动板.{0,18}评估为|DRV-07.{0,18}DRV-08.{0,8}候选变更/]],
};

function materialNameFromRow(text, code) {
  for (const line of text.split(/\r?\n/)) {
    const cells = line.split('|').map((cell) => cell.trim());
    const sheetCode = cells.find((cell) => new RegExp(`^B\\d+=${code}$`, 'i').test(cell));
    const row = sheetCode?.match(/^B(\d+)=/i)?.[1];
    const sheetName = row ? cells.find((cell) => cell.startsWith(`C${row}=`))?.slice(row.length + 2) : '';
    const markdownName = cells[0] === '' && cells[2] === code ? cells[3] : '';
    const name = sheetName || markdownName;
    if (name && /^[\p{Script=Han}]{2,16}$/u.test(name)) return name;
  }
  return '';
}

export function manufacturingNodeLabel(node) {
  return node?.displayName || node?.label || '';
}

export function manufacturingNodeCaption(node) {
  const title = manufacturingNodeLabel(node);
  return node?.displayName && node.label && node.label !== title ? `${title}（${node.label}）` : title;
}

export function nameManufacturingNodes(graph) {
  const nodes = graph.nodes || [];
  const evidence = new Map(nodes.map(({ id, sources }) => [id, [...(sources || [])]]));
  for (const edge of graph.edges || []) {
    for (const id of [edge.source, edge.target]) {
      const related = evidence.get(id);
      if (related) related.push(...(edge.sources || []));
    }
  }
  return nodes.map((node) => {
    const code = node.label?.trim().toUpperCase();
    if (!code || !/^(?:[A-Z][A-Z0-9]*(?:-[A-Z0-9]+)+|[A-Z]+\d+[A-Z0-9]*)$/.test(code) || node.displayName) return node;
    const role = node.layoutRole || layoutRole(node);
    const excerpts = (evidence.get(node.id) || []).map((source) => source.text).filter(Boolean);
    const declaredName = [node.properties?.display_name, node.properties?.name]
      .find((name) => typeof name === 'string' && /^[\p{Script=Han}]{2,16}$/u.test(name));
    const structuredName = (role === 'material' && excerpts.map((text) => materialNameFromRow(text, code)).find(Boolean)) || '';
    const names = Object.hasOwn(teachingNames, code) ? teachingNames[code] : [];
    const description = node.description || '';
    const displayName = declaredName || structuredName || names.find(([, wording]) =>
      [description, ...excerpts.filter((text) => mentions(code, text))].some((text) =>
        text.split(/[。；;\n]/).some((clause) => wording.test(clause) &&
          !/(?:并非|不是|不可称为|不能当作|不应称为)/.test(clause))))?.[0];
    return displayName ? { ...node, displayName } : node;
  });
}

function layoutRole(node) {
  const label = node.label.trim();
  const type = node.type;
  if (/^ECO-/i.test(label) || /变更/.test(type)) return 'change';
  if (/^SOP-/i.test(label) || /指引|规程/.test(type)) return 'instruction';
  if (/^QC-/i.test(label) || /检验|质检|质量标准/.test(type)) return 'quality';
  if (/^PROC-/i.test(label) || /工序/.test(type)) return 'process';
  if (/^L\d{2,}$/i.test(label) || /^(?:产品|产品型号|型号|成品)$/.test(type)) return 'product';
  if (/^(?:DRV|LED|ADP|MAT|PCB)-/i.test(label) || /物料|部件|零件/.test(type)) return 'material';
  if (/^(?:RIG|EQ|DEV)-/i.test(label) || /工位|设备/.test(type)) return 'station';
  if (/^(?:FLICKER|ERR|FAULT)-/i.test(label) || /故障|异常/.test(type)) return 'exception';
  return 'unknown';
}

function compareNodes(left, right) {
  return left.label.localeCompare(right.label, 'zh-CN', { numeric: true }) || left.id.localeCompare(right.id);
}

function statusLabel(edge) {
  return edge.label.split(/[,，、\n]/).map((part) => part.trim());
}

function provenProductMaterial(edge, byId, labels) {
  const nodes = [byId?.get(edge.source), byId?.get(edge.target)];
  const product = nodes.find((node) => node?.layoutRole === 'product');
  const material = nodes.find((node) => node?.layoutRole === 'material');
  if (!product || !material || !labels.some((label) => /产品物料|单台配置|驱动板配置|^使用$/.test(label))) return false;
  const productCode = identifier(product.label);
  const materialCode = identifier(material.label);
  const usesMaterial = /^[a-z0-9-]+$/i.test(productCode) && /^[a-z0-9-]+$/i.test(materialCode)
    ? new RegExp('(?<![a-z0-9_-])' + productCode + '\\s*(?:当前|目前)?\\s*(?:使用|采用)\\s*' +
      materialCode + '(?![a-z0-9_-])', 'i')
    : null;
  return edge.sources.some(({ text }) => {
    // An ECO exclusion can share the packed edge with a positive model explanation or BOM row.
    if (usesMaterial && text.split(/[。；;\n]/).some((clause) =>
      usesMaterial.test(clause) && !/候选|拟使用|不使用|不适用|不涉及|范围外|未生效|试用/.test(clause))) {
      return true;
    }
    const rows = new Map();
    for (const cell of text.split('|')) {
      const located = cell.trim().match(/^[A-Z]+(\d+)=(.*)$/);
      if (!located) continue;
      const [, row, value] = located;
      if (!rows.has(row)) rows.set(row, new Set());
      rows.get(row).add(value.trim());
    }
    return Array.from(rows.values()).some(
      (cells) => cells.has(productCode) && cells.has(materialCode) && cells.has('当前生效'),
    );
  });
}

function everydayRelation(edge, byId) {
  if (!edge.sources.length) return false;
  const labels = statusLabel(edge);
  const mixed = labels.some((label) => /候选|拟替代|不涉及|不适用|范围外|不可互相套用|不得替代|不可替代/.test(label));
  return !mixed || provenProductMaterial(edge, byId, labels);
}

function connectEarlier(edge, node, byId) {
  const adjacent = byId.get(edge.source === node.id ? edge.target : edge.source);
  return stageByRole[adjacent.layoutRole] < stageByRole[node.layoutRole] ? adjacent : null;
}

function collectProductLane(product, byRole, adjacent, byId) {
  const reachable = new Set([product.id]);
  const visible = new Set([product.id]);
  const edges = [];
  for (const [role, limit] of Object.entries(roleLimits)) {
    const matches = [];
    for (const node of byRole.get(role) || []) {
      const parentLinks = adjacent.get(node.id).flatMap((edge) => {
        const parent = connectEarlier(edge, node, byId);
        return parent && reachable.has(parent.id) ? [{ edge, parent }] : [];
      });
      if (!parentLinks.length) continue;
      reachable.add(node.id);
      const parent = parentLinks
        .filter(({ parent }) => visible.has(parent.id))
        .sort(
          (left, right) =>
            stageByRole[right.parent.layoutRole] - stageByRole[left.parent.layoutRole] ||
            right.edge.sources.length - left.edge.sources.length ||
            left.edge.id.localeCompare(right.edge.id),
        )[0];
      if (parent) matches.push({ node, ...parent });
    }
    matches.sort(
      (left, right) =>
        stageByRole[right.parent.layoutRole] - stageByRole[left.parent.layoutRole] ||
        right.edge.sources.length - left.edge.sources.length ||
        compareNodes(left.node, right.node),
    );
    for (const { node, edge } of matches.slice(0, limit)) {
      visible.add(node.id);
      edges.push(edge);
    }
  }
  return { reachable, visible, edges };
}

function laneSpine(product, lane, byId) {
  const roles = ['product', 'material', 'process', 'quality'];
  const visit = (node, stage) => {
    const choices = lane.edges.flatMap((edge) => {
      if (edge.source !== node.id && edge.target !== node.id) return [];
      const next = byId.get(edge.source === node.id ? edge.target : edge.source);
      const nextStage = roles.indexOf(next.layoutRole);
      if (nextStage <= stage) return [];
      const tail = visit(next, nextStage);
      return [{ nodes: [node, ...tail.nodes], edges: [edge, ...tail.edges] }];
    });
    return choices.sort((left, right) => right.edges.length - left.edges.length
      || right.edges[0].sources.length - left.edges[0].sources.length
      || compareNodes(left.nodes[1], right.nodes[1]))[0] || { nodes: [node], edges: [] };
  };
  return visit(product, 0);
}

function identifier(label) {
  return label.match(/[A-Z][A-Z0-9]*(?:-[A-Z0-9]+)+|[A-Z]+\d{2,}/i)?.[0] || label;
}

function mentions(label, text) {
  const term = identifier(label);
  if (!/^[a-z0-9-]+$/i.test(term)) return text.includes(term);
  return new RegExp(`(?<![a-z0-9_-])${term}(?![a-z0-9_-])`, 'i').test(text);
}

function materialProof(role, node, change, source) {
  const text = source.text;
  if (!mentions(change.label, text) || !mentions(node.label, text)) return false;
  const token = identifier(node.label);
  if (!/^[a-z0-9-]+$/i.test(token)) return false;
  const code = `(?<![a-z0-9_-])${token}(?![a-z0-9_-])`;
  const changeId = identifier(change.label);
  const candidateOfChange = /^[a-z0-9-]+$/i.test(changeId) ? `|\\s*${changeId}\\s*(?:的)?` : '';
  const status =
    role === 'current'
      ? `(?:当前生效|仍在使用|生效驱动板|现用)(?:的)?(?:驱动板|物料|配置)?(?:仍|是|为|采用|使用|[:：]|\\s)*${code}|${code}\\s*(?:仍然?生效|是当前配置|仍为当前配置|(?:是|为)当前生效)`
      : `(?:评估为|评估换为|拟(?:更?换|改|替代)为|候选(?:替代件|驱动板|方案)?[为：:]?)\\s*${code}|${code}\\s*(?:仍)?(?:是|作为|为)(?:\\s*[a-z]+\\d{2,}\\s*的${candidateOfChange})?\\s*候选`;
  return new RegExp(status, 'i').test(text);
}

function directProof(role, node, change, source) {
  if (role === 'current' || role === 'candidate') return materialProof(role, node, change, source);
  if (!mentions(change.label, source.text) || !mentions(node.label, source.text)) return false;
  const clauses = source.text.split(/[。；;\n]/);
  if (role === 'excluded')
    return clauses.some((clause) => {
      const exclusion = clause.match(/(?:不涉及|不适用(?:于)?|排除|范围外)[^，,]*/)?.[0];
      return exclusion && mentions(change.label, clause) && mentions(node.label, exclusion);
    });
  return clauses.some(
    (clause) =>
      !/不涉及|不适用|排除|范围外/.test(clause) &&
      /评审范围|适配确认|复核对象|纳入评审|额外复核|受影响/.test(clause) &&
      mentions(node.label, clause),
  );
}

function reviewRolesFor(node, edge, change, caseSources) {
  const labels = statusLabel(edge);
  const candidates = [
    ['excluded', /^(?:不涉及|不适用|范围外|明确排除|排除对象)$/],
    ['current', /^(?:当前生效|当前配置|生效配置|现用|变更来源|评估基准)$/],
    ['candidate', /^(?:候选替代|候选变更|候选驱动板|候选物料|候选|拟替代)$/],
    ['affected', /评审范围|适配确认|复核对象|复核确认|额外复核|受影响/],
  ];
  return candidates.flatMap(([role, pattern]) => {
    if ((role === 'current' || role === 'candidate') && node.layoutRole !== 'material') return [];
    if (role === 'affected' && !['process', 'instruction', 'quality', 'station', 'exception'].includes(node.layoutRole))
      return [];
    if (!labels.some((label) => pattern.test(label))) return [];
    const sources = role === 'current' || role === 'candidate' ? [...edge.sources, ...caseSources] : edge.sources;
    const proven = new Map();
    for (const source of sources) {
      if (directProof(role, node, change, source)) {
        const key = JSON.stringify([source.documentId, source.version, source.locator]);
        if (!proven.has(key)) proven.set(key, source);
      }
    }
    return proven.size ? [{ node, edge, role, sources: [...proven.values()] }] : [];
  });
}

function pendingSources(change, neighbors) {
  const sources = new Map();
  for (const source of [...change.sources, ...neighbors.flatMap(({ edge }) => edge.sources)]) {
    const clauses = source.text.split(/[。；;\n]/).filter((clause) => mentions(change.label, clause));
    if (clauses.some((clause) => /状态(?:为|更新为)已批准|现已(?:正式)?批准|评审已通过/.test(clause))) return [];
    const pending = clauses.some((clause) =>
      /状态为(?:待评审|尚未批准|未批准)|(?:仍为|仍处于)待评审|待评审[，、, ]*(?:尚)?未批准/.test(clause),
    );
    if (pending) sources.set(JSON.stringify([source.documentId, source.version, source.locator]), source);
  }
  return [...sources.values()];
}

function reviewRelations(change, byId, edges) {
  const neighbors = edges
    .flatMap((edge) => {
      const node = byId.get(edge.source === change.id ? edge.target : edge.source);
      return node && node.id !== change.id && edge.sources.length ? [{ node, edge }] : [];
    })
    .sort((left, right) => compareNodes(left.node, right.node));
  // The graph service may return a different excerpt for either material edge after a rebuild.
  // An active case excerpt can confirm the role only if it names both this change and this material.
  const caseSources = [...change.sources, ...neighbors.flatMap(({ edge }) => edge.sources)];
  const classified = neighbors.flatMap(({ node, edge }) => reviewRolesFor(node, edge, change, caseSources));
  const rolesByNode = new Map();
  for (const { node, role } of classified) {
    rolesByNode.set(node.id, new Set([...(rolesByNode.get(node.id) || []), role]));
  }
  const verified = classified.filter(({ node }) => rolesByNode.get(node.id).size === 1);
  const related = Object.fromEntries(
    reviewRoles.map((role) => [role, verified.filter((entry) => entry.role === role)]),
  );
  const statusSources = pendingSources(change, neighbors);
  const applicableProducts = new Map(neighbors.flatMap(({ node, edge }) => {
    if (node.layoutRole !== 'product' || related.excluded.some((entry) => entry.node.id === node.id)) return [];
    const scope = edge.sources.some(({ text }) => text.split(/[。；;\n]/).some((clause) =>
      mentions(node.label, clause) && mentions(change.label, clause) &&
      /评审范围|候选变更|变更评审/.test(clause) && !/不涉及|不适用|排除|范围外/.test(clause)));
    return scope ? [[node.id, node]] : [];
  }));
  const product = applicableProducts.size === 1 ? applicableProducts.values().next().value : null;
  return {
    title: `${change.label} 变更研判`,
    node: change,
    product,
    status: statusSources.length ? { label: '待评审', sources: statusSources } : null,
    neighbors,
    scopeCount: new Set(verified.map(({ node }) => node.id)).size,
    ...related,
  };
}

/** Present views of the existing authorized, normalized graph and its verified excerpts. */
export function buildManufacturingView(graph, mode, { focusId = '', addedNodeIds = [] } = {}) {
  const nodes = nameManufacturingNodes(graph).map((node) => ({ ...node, layoutRole: layoutRole(node) }));
  const byId = new Map(nodes.map((node) => [node.id, node]));
  const products = nodes.filter(({ layoutRole }) => layoutRole === 'product').sort(compareNodes);
  const productChoices = products.map(({ id, label }) => ({ id, label }));
  const showEco = mode === 'eco';
  const changeNodes = nodes.filter(({ layoutRole }) => layoutRole === 'change').sort(compareNodes);
  const change = showEco ? changeNodes.find(({ id }) => id === focusId) || changeNodes[0] : null;
  const selectedProduct = !showEco && products.find(({ id }) => id === focusId);
  const adjacent = new Map(nodes.map(({ id }) => [id, []]));
  for (const edge of graph.edges.filter((edge) => everydayRelation(edge, byId))) {
    adjacent.get(edge.source).push(edge);
    adjacent.get(edge.target).push(edge);
  }
  const byRole = groupByRole(nodes);
  const lanes = new Map(products.map((node) => [node.id, collectProductLane(node, byRole, adjacent, byId)]));
  const owners = new Map();
  for (const [productId, lane] of lanes) {
    for (const id of lane.reachable) owners.set(id, [...(owners.get(id) || []), productId]);
  }
  const visible = new Set(addedNodeIds);
  const edges = new Map();
  const spineNodes = new Set();
  const spineEdges = new Set();
  const contextEdges = new Set();
  let review = null;
  if (change) {
    visible.add(change.id);
    review = reviewRelations(
      change,
      byId,
      graph.edges.filter(({ source, target }) => source === change.id || target === change.id),
    );
    for (const { node, edge } of review.neighbors) {
      visible.add(node.id);
      edges.set(edge.id, edge);
    }
    const lane = lanes.get(review.product?.id);
    for (const edge of lane?.edges || []) {
      if (visible.has(edge.source) && visible.has(edge.target)) {
        edges.set(edge.id, edge);
        contextEdges.add(edge.id);
      }
    }
  } else if (!showEco) {
    for (const node of selectedProduct ? [selectedProduct] : products) {
      const lane = lanes.get(node.id);
      for (const id of lane.visible) visible.add(id);
      for (const edge of lane.edges) edges.set(edge.id, edge);
      const spine = laneSpine(node, lane, byId);
      for (const { id } of spine.nodes) spineNodes.add(id);
      for (const { id } of spine.edges) spineEdges.add(id);
    }
  }
  const added = new Set(addedNodeIds);
  for (const edge of graph.edges) {
    if (
      visible.has(edge.source) &&
      visible.has(edge.target) &&
      (added.has(edge.source) || added.has(edge.target)) &&
      edge.sources.length
    )
      edges.set(edge.id, edge);
  }
  const nodeReviewRoles = new Map();
  const edgeReviewRoles = new Map();
  const edgeReviewSources = new Map();
  for (const role of reviewRoles) {
    for (const { node, edge, sources } of review?.[role] || []) {
      nodeReviewRoles.set(node.id, role);
      edgeReviewRoles.set(edge.id, role);
      edgeReviewSources.set(edge.id, sources);
    }
  }
  return {
    graph: {
      nodes: nodes
        .filter(({ id }) => visible.has(id))
        .map((node) => {
          const productIds = owners.get(node.id);
          return {
            ...node,
            productId: productIds?.length === 1 ? productIds[0] : undefined,
            reviewRole: nodeReviewRoles.get(node.id),
            primary: spineNodes.has(node.id),
          };
        }),
      edges: [...edges.values()].map((edge) => ({
        ...edge,
        sources: edgeReviewSources.get(edge.id) || edge.sources,
        reviewRole: edgeReviewRoles.get(edge.id) || (contextEdges.has(edge.id) ? 'baseline' : undefined),
        primary: spineEdges.has(edge.id),
      })),
      truncated: graph.truncated,
    },
    focusId: change?.id || selectedProduct?.id || (!showEco ? products[0]?.id : undefined) || '',
    review,
    productChoices,
  };
}

function groupByRole(nodes) {
  const result = new Map();
  for (const node of nodes) {
    if (!result.has(node.layoutRole)) result.set(node.layoutRole, []);
    result.get(node.layoutRole).push(node);
  }
  return result;
}
