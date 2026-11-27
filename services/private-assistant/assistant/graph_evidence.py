from collections import defaultdict
import re

from psycopg import sql
from psycopg.types.json import Jsonb

from .answers import graph_citations
from .chunking import located_spans
from .ontology import identifier_pattern, missing_identifiers

MAX_DISPLAY_EDGES = 600
MAX_LOCATION_CHUNKS_PER_RECORD = 4
MAX_ANSWER_RELATIONSHIPS = 12


def _source_key(row):
    return row['documentId'], row['version'], row.get('hash'), row['locator'], row['text']


def _chunk_ids(properties):
    value = properties.get('source_id')
    if not isinstance(value, str):
        return []
    return list(dict.fromkeys(part for part in value.split('<SEP>') if part))


def supported_graph_context(graph_data, graph_citations, citations):
    """Keep graph clues linked to version-checked excerpts in the final citation list."""
    chunks_by_source = defaultdict(set)
    for row in graph_citations:
        if row.get('chunkId'):
            chunks_by_source[_source_key(row)].add(row['chunkId'])
    cited_chunks = [(row, chunks_by_source[_source_key(row)]) for row in citations]

    context = {'entities': [], 'relationships': []}
    for kind, label_keys in (('entities', ('entity_name',)), ('relationships', ('src_id', 'tgt_id'))):
        for clue in graph_data.get(kind, []):
            chunk_ids = set(_chunk_ids(clue))
            matched = [(row, ids & chunk_ids) for row, ids in cited_chunks if ids & chunk_ids]
            sources = [row for row, _ in matched]
            labels = ' '.join(clue.get(key) or '' for key in label_keys)
            if not sources or missing_identifiers(labels, sources):
                continue
            record = {**clue, 'citationIds': [row['id'] for row in sources]}
            if kind == 'relationships':
                record['citationChunkIds'] = {row['id']: sorted(ids) for row, ids in matched}
            context[kind].append(record)
    return context


def citation_bound_relationships(edges, chunks, citations):
    """An existing edge may be shown only when one cited excerpt covers both endpoints."""
    cited_locations = defaultdict(list)
    for citation in citations:
        key = (citation['documentId'], citation['version'], citation['hash'], citation['locator'])
        cited_locations[key].append(citation)
    cited_chunks = defaultdict(dict)
    for chunk in chunks:
        source = re.match(r'^([a-f0-9]{32}):v(\d+):([a-f0-9]{64}):', chunk['file_path'])
        if not source:
            continue
        for locator, text in located_spans(chunk['content']):
            key = (source[1], int(source[2]), source[3], locator)
            span = ''.join(text.split())
            for citation in cited_locations[key]:
                excerpt = ''.join(citation['text'].split())
                if excerpt and excerpt in span:
                    cited_chunks[chunk['chunk_id']][citation['id']] = citation

    relationships = []
    for edge in edges:
        matched = defaultdict(list)
        for chunk_id in _chunk_ids(edge):
            for citation in cited_chunks.get(chunk_id, {}).values():
                if all(_mentions(edge[key], citation['text']) for key in ('src_id', 'tgt_id')):
                    matched[citation['id']].append(chunk_id)
        if matched:
            relationships.append({**edge, 'source_id': '<SEP>'.join(dict.fromkeys(
                chunk for ids in matched.values() for chunk in ids)),
                'citationIds': list(matched), 'citationChunkIds': dict(matched), 'citationBound': True})
    rank = {citation['id']: index for index, citation in enumerate(citations)}
    relationships.sort(key=lambda edge: min(rank[citation_id] for citation_id in edge['citationIds']))
    return relationships[:MAX_ANSWER_RELATIONSHIPS]


def retrieve_citation_relationships(db, generation, citations):
    """Read only the published generation and the documents already cited in this answer."""
    graph_name = generation + '_chunk_entity_relation'
    if not db.execute("SELECT 1 FROM ag_catalog.ag_graph WHERE name=%s", (graph_name,)).fetchone():
        return []
    document_versions = sorted({f"{row['documentId']}-v{row['version']}" for row in citations})
    chunks = db.execute("""SELECT id AS chunk_id, file_path, content FROM public.lightrag_doc_chunks
        WHERE workspace=%s AND full_doc_id=ANY(%s) AND octet_length(content)<=16384""",
        (generation, document_versions)).fetchall()
    if not chunks:
        return []
    graph = sql.Identifier(graph_name)
    edges = db.execute(sql.SQL("""SELECT a.properties::text::jsonb->>'entity_id' AS src_id,
        b.properties::text::jsonb->>'entity_id' AS tgt_id, r.properties::text::jsonb->>'source_id' AS source_id
        FROM {}."DIRECTED" r JOIN {}.base a ON a.id OPERATOR(ag_catalog.=) r.start_id
        JOIN {}.base b ON b.id OPERATOR(ag_catalog.=) r.end_id
        WHERE string_to_array(r.properties::text::jsonb->>'source_id','<SEP>') && %s
        ORDER BY src_id,tgt_id""").format(graph, graph, graph), ([chunk['chunk_id'] for chunk in chunks],)).fetchall()
    return citation_bound_relationships(edges, chunks, citations)


def attach_published_graph_sources(db, generation, graph):
    """Resolve only the locations recorded on the displayed AGE nodes and relationships."""
    nodes = graph.get('nodes', [])
    edges = graph.get('edges', [])
    shown_edges = edges[:MAX_DISPLAY_EDGES]
    labels = {node['id']: (node.get('properties') or {}).get('entity_id', '') for node in nodes}
    records = [(node, [labels[node['id']]]) for node in nodes]
    records += [(edge, [labels.get(edge['source'], ''), labels.get(edge['target'], '')]) for edge in shown_edges]
    attributed = [(record, terms, _chunk_ids(record.get('properties') or {})[:MAX_LOCATION_CHUNKS_PER_RECORD])
                  for record, terms in records]
    ids = list(dict.fromkeys(chunk_id for _, _, chunk_ids in attributed for chunk_id in chunk_ids))
    sources = _published_locations(db, generation, ids)
    for record, terms, chunk_ids in attributed:
        record['sources'] = _located_record_sources(sources, terms, chunk_ids)
    return {**graph, 'edges': shown_edges, 'is_truncated': bool(graph.get('is_truncated') or len(edges) > len(shown_edges))}


def _published_locations(db, generation, ids):
    by_chunk = defaultdict(list)
    if not ids or not db.execute("SELECT to_regclass('public.lightrag_doc_chunks') AS name").fetchone()['name']:
        return by_chunk
    chunks = db.execute("""SELECT c.id AS chunk_id,c.file_path,c.content,d.id AS document_id
        FROM public.lightrag_doc_chunks c JOIN documents d ON d.id=split_part(c.file_path,':',1)
        WHERE c.workspace=%s AND c.id=ANY(%s) AND NOT d.deleted AND d.vector_version>0
          AND c.full_doc_id=d.id || '-v' || d.vector_version
          AND octet_length(c.content)<=16384""", (generation, ids)).fetchall()
    if not chunks:
        return by_chunk
    wanted = defaultdict(set)
    for chunk in chunks:
        wanted[chunk['document_id']].update(locator for locator, _ in located_spans(chunk['content']))
    documents = db.execute("""SELECT d.id,d.active_name AS name,d.vector_version AS version,d.active_hash AS hash,
        (SELECT coalesce(jsonb_agg(piece),'[]'::jsonb) FROM jsonb_array_elements(d.active_pieces) AS parts(piece)
            WHERE w.locators ? (piece->>'locator')) AS pieces
        FROM jsonb_each(%s) AS w(id,locators) JOIN documents d ON d.id=w.id
        WHERE NOT d.deleted AND d.vector_version>0""",
        (Jsonb({document: sorted(locators) for document, locators in wanted.items()}),)).fetchall()
    for row in graph_citations({'chunks': chunks}, documents):
        by_chunk[row['chunkId']].append(row)
    return by_chunk


def _located_record_sources(sources, terms, chunk_ids):
    if not all(terms):
        return []
    endpoints = set(terms)
    for chunk_id in chunk_ids:
        rows = sources.get(chunk_id, [])
        terms_by_row = [{term for term in endpoints if _mentions(term, row['text'])} for row in rows]
        if not endpoints.issubset(set().union(*terms_by_row)):
            continue
        # Prefer one excerpt covering both endpoints; a packed chunk may need two located spans.
        selected = next(([row] for row, found in zip(rows, terms_by_row) if found == endpoints), None)
        if selected is None:
            selected = [next(row for row, found in zip(rows, terms_by_row) if term in found) for term in terms]
        return [{key: row[key] for key in ('documentId', 'version', 'hash', 'name', 'locator', 'text')}
                for row in selected]
    return []


def _mentions(label, text):
    if re.fullmatch(r'[A-Za-z0-9][A-Za-z0-9_-]*', label):
        return re.search(identifier_pattern(label), text, re.IGNORECASE) is not None
    return ''.join(label.casefold().split()) in ''.join(text.casefold().split())
