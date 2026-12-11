import os
import re
from dataclasses import dataclass
from io import BytesIO
from typing import List, Tuple

import numpy as np
import streamlit as st
from google import genai
from google.genai import types
from pypdf import PdfReader

PRIMARY_MODEL = "gemini-4-hydrogen"
FALLBACK_MODEL = "gemini-3.5-flash-lite"
EMBEDDING_MODEL = "gemini-embedding-2"

STOP_WORDS = {
    "a", "an", "the", "and", "or", "but", "in", "on", "at", "to", "for", "of",
    "with", "by", "from", "as", "is", "are", "was", "were", "be", "been",
    "have", "has", "had", "do", "does", "did", "what", "which", "who", "where",
    "when", "why", "how", "this", "that", "these", "those", "it", "its", "my",
}


@dataclass
class DocChunk:
    doc_name: str
    chunk_index: int
    page_number: int
    text: str
    embedding: np.ndarray


def get_client() -> genai.Client:
    api_key = None
    try:
        api_key = st.secrets.get("GEMINI_API_KEY")
    except Exception:
        pass
    api_key = api_key or os.environ.get("GEMINI_API_KEY")
    if not api_key:
        st.error(
            "GEMINI_API_KEY is missing. Add it in Streamlit Cloud under "
            "App Settings -> Secrets as `GEMINI_API_KEY = \"your-key\"`."
        )
        st.stop()
    return genai.Client(api_key=api_key)


def extract_file_text(uploaded_file) -> List[Tuple[int, str]]:
    name = uploaded_file.name.lower()
    raw_bytes = uploaded_file.getvalue()

    if name.endswith(".pdf"):
        reader = PdfReader(BytesIO(raw_bytes))
        pages: List[Tuple[int, str]] = []
        for idx, page in enumerate(reader.pages, start=1):
            text = (page.extract_text() or "").strip()
            if text:
                pages.append((idx, text))
        return pages

    text = raw_bytes.decode("utf-8", errors="ignore").strip()
    return [(1, text)] if text else []


def chunk_pages(
    doc_name: str,
    pages: List[Tuple[int, str]],
    chunk_size: int = 650,
    overlap: int = 120,
) -> List[Tuple[int, str]]:
    chunks: List[Tuple[int, str]] = []
    for page_num, page_text in pages:
        paragraphs = [p.strip() for p in re.split(r"\n\s*\n", page_text) if p.strip()]
        buf = ""
        for para in paragraphs:
            if len(buf) + len(para) + 2 > chunk_size and buf:
                chunks.append((page_num, buf.strip()))
                tail = buf[-overlap:].strip() if overlap > 0 else ""
                buf = f"{tail}\n\n{para}" if tail else para
            else:
                buf = f"{buf}\n\n{para}" if buf else para
        if buf.strip():
            chunks.append((page_num, buf.strip()))
    return chunks


def embed_texts(client: genai.Client, texts: List[str]) -> List[np.ndarray]:
    vectors: List[np.ndarray] = []
    batch_size = 20
    for i in range(0, len(texts), batch_size):
        batch = texts[i : i + batch_size]
        contents = [types.Content(parts=[types.Part.from_text(text=t)]) for t in batch]
        result = client.models.embed_content(model=EMBEDDING_MODEL, contents=contents)
        for emb in result.embeddings:
            arr = np.array(emb.values, dtype=np.float32)
            norm = np.linalg.norm(arr)
            vectors.append(arr / norm if norm > 0 else arr)
    return vectors


def hybrid_retrieve(
    query: str,
    query_vec: np.ndarray,
    chunks: List[DocChunk],
    top_k: int,
    min_score: float,
) -> List[Tuple[DocChunk, float]]:
    terms = [
        t
        for t in re.findall(r"[a-z0-9.+_-]+", query.lower())
        if len(t) >= 2 and t not in STOP_WORDS
    ]
    scored: List[Tuple[DocChunk, float]] = []
    for chunk in chunks:
        vec_score = float(np.clip(np.dot(query_vec, chunk.embedding), 0.0, 1.0))
        if terms:
            low = chunk.text.lower()
            lex_score = sum(1 for t in terms if t in low) / len(terms)
        else:
            lex_score = 0.0
        score = min(1.0, 0.78 * vec_score + 0.22 * lex_score)
        if score >= min_score:
            scored.append((chunk, score))

    scored.sort(key=lambda item: item[1], reverse=True)
    return scored[:top_k]


def generate_grounded_answer(
    client: genai.Client,
    query: str,
    retrieved: List[Tuple[DocChunk, float]],
    strict_grounding: bool,
) -> str:
    if retrieved:
        context_parts = [
            f"[{idx}] Document: {chunk.doc_name} | Page {chunk.page_number} | Relevance: {score * 100:.0f}%\n{chunk.text}"
            for idx, (chunk, score) in enumerate(retrieved, start=1)
        ]
        context = "\n\n---\n\n".join(context_parts)
    else:
        context = "NO MATCHING EXCERPTS FOUND ABOVE THE SIMILARITY THRESHOLD."

    if strict_grounding:
        system_instruction = (
            "You are Folio, a RAG assistant answering strictly from the numbered document excerpts below. "
            "Cite sources inline with [1], [2]. If the excerpts do not contain the answer, clearly state "
            "'I could not find this information in your uploaded documents.'"
        )
    else:
        system_instruction = (
            "You are Folio, a RAG assistant prioritizing the numbered document excerpts below. "
            "Cite sources inline with [1], [2] and clearly label any general context not in the documents."
        )

    prompt = f"RETRIEVED DOCUMENT EXCERPTS:\n\n{context}\n\nUSER QUESTION:\n{query}"

    for model in (PRIMARY_MODEL, FALLBACK_MODEL):
        try:
            response = client.models.generate_content(
                model=model,
                contents=prompt,
                config=types.GenerateContentConfig(system_instruction=system_instruction),
            )
            return response.text or "No response generated."
        except Exception as exc:
            if model == FALLBACK_MODEL or "503" not in str(exc):
                raise
    return "No response generated."


def main() -> None:
    st.set_page_config(page_title="Folio — Document RAG Assistant", layout="wide")
    st.title("Folio — Document RAG Assistant")
    st.caption("Upload PDF, TXT, Markdown, CSV, or JSON documents and ask grounded questions with citations.")

    if "chunks" not in st.session_state:
        st.session_state.chunks = []
    if "indexed_files" not in st.session_state:
        st.session_state.indexed_files = set()
    if "messages" not in st.session_state:
        st.session_state.messages = []

    client = get_client()

    with st.sidebar:
        st.header("Your Documents")
        uploaded_files = st.file_uploader(
            "Upload documents",
            type=["pdf", "txt", "md", "csv", "json"],
            accept_multiple_files=True,
        )

        strict_grounding = st.toggle("Strict document grounding", value=True)
        top_k = st.slider("Top-K retrieved chunks", 1, 10, 5)
        min_score = st.slider("Minimum similarity threshold", 0.10, 0.75, 0.25, 0.05)

        if uploaded_files:
            for file in uploaded_files:
                file_key = f"{file.name}:{file.size}"
                if file_key not in st.session_state.indexed_files:
                    with st.spinner(f"Indexing {file.name}..."):
                        pages = extract_file_text(file)
                        raw_chunks = chunk_pages(file.name, pages)
                        if raw_chunks:
                            embeddings = embed_texts(client, [text for _, text in raw_chunks])
                            for idx, ((page_num, text), emb) in enumerate(zip(raw_chunks, embeddings)):
                                st.session_state.chunks.append(
                                    DocChunk(
                                        doc_name=file.name,
                                        chunk_index=idx,
                                        page_number=page_num,
                                        text=text,
                                        embedding=emb,
                                    )
                                )
                            st.session_state.indexed_files.add(file_key)

        st.divider()
        st.write(f"Indexed chunks: **{len(st.session_state.chunks)}**")
        if st.button("Clear documents & chat", use_container_width=True):
            st.session_state.chunks = []
            st.session_state.indexed_files = set()
            st.session_state.messages = []
            st.rerun()

    for msg in st.session_state.messages:
        with st.chat_message(msg["role"]):
            st.markdown(msg["content"])
            if msg.get("sources"):
                with st.expander(f"Retrieved sources ({len(msg['sources'])})"):
                    for idx, (doc_name, page_num, score, text) in enumerate(msg["sources"], start=1):
                        st.markdown(f"**[{idx}] {doc_name}** · Page {page_num} · `{score * 100:.0f}%`")
                        st.caption(text)

    if prompt := st.chat_input("Ask a question about your uploaded documents..."):
        if not st.session_state.chunks:
            st.warning("Upload at least one document in the sidebar first.")
            return

        st.session_state.messages.append({"role": "user", "content": prompt})
        with st.chat_message("user"):
            st.markdown(prompt)

        with st.chat_message("assistant"):
            with st.spinner("Searching documents and generating grounded answer..."):
                query_vec = embed_texts(client, [prompt])[0]
                retrieved = hybrid_retrieve(
                    prompt, query_vec, st.session_state.chunks, top_k, min_score
                )
                answer = generate_grounded_answer(client, prompt, retrieved, strict_grounding)
                st.markdown(answer)

                sources_dump = [
                    (chunk.doc_name, chunk.page_number, score, chunk.text)
                    for chunk, score in retrieved
                ]
                if sources_dump:
                    with st.expander(f"Retrieved sources ({len(sources_dump)})"):
                        for idx, (doc_name, page_num, score, text) in enumerate(sources_dump, start=1):
                            st.markdown(f"**[{idx}] {doc_name}** · Page {page_num} · `{score * 100:.0f}%`")
                            st.caption(text)

        st.session_state.messages.append(
            {"role": "assistant", "content": answer, "sources": sources_dump}
        )


if __name__ == "__main__":
    main()
