// Spatial Obsidian-style Canvas board for pinning note cards, sticky text cards, groups, and curved connectors.
import {
	AddIcon,
	AutoAwesomeIcon,
	CompressIcon,
	DeleteIcon,
	DescriptionIcon,
	ErrorLine,
	LayersIcon,
	OpenInNewIcon,
	useAction,
	useMessages,
} from "@earendil-works/pi-roam/v1/web";
import {
	type PointerEvent as ReactPointerEvent,
	useCallback,
	useEffect,
	useMemo,
	useRef,
	useState,
} from "react";
import type {
	CanvasColor,
	CanvasDetail,
	CanvasEdge,
	CanvasNode,
	CanvasSide,
	CanvasViewport,
} from "../contract.ts";
import { messages } from "../messages.ts";
import { CANVAS_CARD_COLORS } from "./colors.ts";
import { useVault } from "./context.tsx";
import styles from "./vault.module.css";

const COLOR_KEYS: readonly CanvasColor[] = [
	"default",
	"violet",
	"blue",
	"teal",
	"green",
	"amber",
	"coral",
];

function anchorPoint(node: CanvasNode, side: CanvasSide) {
	switch (side) {
		case "top":
			return { x: node.x + node.w / 2, y: node.y };
		case "right":
			return { x: node.x + node.w, y: node.y + node.h / 2 };
		case "bottom":
			return { x: node.x + node.w / 2, y: node.y + node.h };
		case "left":
			return { x: node.x, y: node.y + node.h / 2 };
	}
}

function controlOffset(side: CanvasSide, dist: number) {
	switch (side) {
		case "top":
			return { x: 0, y: -dist };
		case "right":
			return { x: dist, y: 0 };
		case "bottom":
			return { x: 0, y: dist };
		case "left":
			return { x: -dist, y: 0 };
	}
}

function bezierPath(
	from: { x: number; y: number },
	fromSide: CanvasSide,
	to: { x: number; y: number },
	toSide: CanvasSide,
) {
	const dist = Math.max(
		45,
		Math.min(180, Math.hypot(to.x - from.x, to.y - from.y) * 0.45),
	);
	const c1 = controlOffset(fromSide, dist);
	const c2 = controlOffset(toSide, dist);
	return `M ${from.x} ${from.y} C ${from.x + c1.x} ${from.y + c1.y}, ${to.x + c2.x} ${to.y + c2.y}, ${to.x} ${to.y}`;
}

export function CanvasGalleryView() {
	const { t } = useMessages(messages);
	const { api, overview, defaultWriteSpace, spaceFilter, go } = useVault();
	const { overlap } = useAction(api);
	const [creating, setCreating] = useState(false);
	const [newName, setNewName] = useState("");
	const [error, setError] = useState<string | null>(null);

	const canvases = overview?.canvases ?? [];

	const createEmpty = async (name: string) => {
		setCreating(true);
		await overlap(async (ctx) => {
			try {
				const created = await api.plain.saveCanvas(
					{
						space: defaultWriteSpace,
						name: name.trim() || "Untitled Canvas",
						nodes: [],
						edges: [],
					},
					ctx,
				);
				setNewName("");
				go({ kind: "canvas", canvasId: created.id });
			} catch (err) {
				setError(
					err instanceof Error ? err.message : "Could not create canvas",
				);
			} finally {
				setCreating(false);
			}
		});
	};

	const generateFromGraph = async () => {
		setCreating(true);
		await overlap(async (ctx) => {
			try {
				const g = await api.plain.graph(
					{
						...(spaceFilter !== undefined ? { space: spaceFilter } : {}),
						includeConnected: true,
						includeGhosts: false,
						includeOrphans: true,
					},
					ctx,
				);
				const topNotes = g.nodes
					.filter((n) => !n.ghost)
					.sort((a, b) => b.degree - a.degree)
					.slice(0, 24);
				const cols = Math.max(1, Math.ceil(Math.sqrt(topNotes.length)));
				const nodes: CanvasNode[] = topNotes.map((n, idx) => ({
					id: `node-${n.id}`,
					kind: "note",
					noteId: n.id,
					x: (idx % cols) * 320,
					y: Math.floor(idx / cols) * 200,
					w: 260,
					h: 136,
					color: n.pinned ? "violet" : "default",
				}));
				const nodeIdSet = new Set(topNotes.map((n) => n.id));
				const edges: CanvasEdge[] = g.edges
					.filter((e) => nodeIdSet.has(e.source) && nodeIdSet.has(e.target))
					.slice(0, 48)
					.map((e, idx) => ({
						id: `edge-${idx}`,
						fromNode: `node-${e.source}`,
						fromSide: "right",
						toNode: `node-${e.target}`,
						toSide: "left",
					}));
				const created = await api.plain.saveCanvas(
					{
						space: defaultWriteSpace,
						name: "Vault Map",
						nodes,
						edges,
						viewport: { x: 80, y: 80, zoom: 0.85 },
					},
					ctx,
				);
				go({ kind: "canvas", canvasId: created.id });
			} catch (err) {
				setError(err instanceof Error ? err.message : "Could not seed canvas");
			} finally {
				setCreating(false);
			}
		});
	};

	return (
		<div className={styles["canvasGallery"]}>
			<header className={styles["galleryHeader"]}>
				<div className={styles["galleryTitleRow"]}>
					<LayersIcon />
					<h1>{t("canvas")}</h1>
				</div>
				<div className={styles["galleryActions"]}>
					<form
						className={styles["inlineCreateForm"]}
						onSubmit={(e) => {
							e.preventDefault();
							void createEmpty(newName);
						}}
					>
						<input
							aria-label="Canvas name"
							className={styles["inlineInput"]}
							onChange={(e) => setNewName(e.target.value)}
							placeholder="New canvas name…"
							value={newName}
						/>
						<button
							className={styles["primaryBtnSmall"]}
							disabled={creating}
							type="submit"
						>
							<AddIcon />
							<span>{t("newCanvas")}</span>
						</button>
					</form>
					<button
						className={styles["secondaryBtnSmall"]}
						disabled={creating || (overview?.notes.length ?? 0) === 0}
						onClick={() => void generateFromGraph()}
						title="Auto-arrange top linked notes on a new canvas"
						type="button"
					>
						<AutoAwesomeIcon />
						<span>Seed from Graph</span>
					</button>
				</div>
			</header>

			{error ? <ErrorLine text={error} /> : null}

			{canvases.length === 0 ? (
				<div className={styles["graphEmpty"]}>
					<div className={styles["graphEmptyIcon"]}>
						<LayersIcon />
					</div>
					<div className={styles["graphEmptyTitle"]}>{t("emptyCanvases")}</div>
					<div className={styles["graphEmptyActions"]}>
						<button
							className={styles["primaryBtn"]}
							disabled={creating}
							onClick={() => void createEmpty("Untitled Canvas")}
							type="button"
						>
							<AddIcon />
							<span>{t("newCanvas")}</span>
						</button>
						{(overview?.notes.length ?? 0) > 0 ? (
							<button
								className={styles["secondaryBtn"]}
								disabled={creating}
								onClick={() => void generateFromGraph()}
								type="button"
							>
								<AutoAwesomeIcon />
								<span>Seed from Graph</span>
							</button>
						) : null}
					</div>
				</div>
			) : (
				<div className={styles["canvasGrid"]}>
					{canvases.map((c) => (
						<button
							className={styles["canvasCardTile"]}
							key={c.id}
							onClick={() => go({ kind: "canvas", canvasId: c.id })}
							type="button"
						>
							<div className={styles["canvasTileTop"]}>
								<span className={styles["canvasTileName"]}>{c.name}</span>
								<span className={styles["treeSpaceBadge"]}>{c.spaceName}</span>
							</div>
							<div className={styles["canvasTileMeta"]}>
								{c.nodeCount} cards · {c.edgeCount} links
							</div>
						</button>
					))}
				</div>
			)}
		</div>
	);
}

export function CanvasBoardView({ canvasId }: { readonly canvasId: string }) {
	const { api, revision, overview, openNote, flushSaveCanvas, go } = useVault();
	const { overlap } = useAction(api);

	const [canvas, setCanvas] = useState<CanvasDetail | null>(null);
	const [nodes, setNodes] = useState<CanvasNode[]>([]);
	const [edges, setEdges] = useState<CanvasEdge[]>([]);
	const [viewport, setViewport] = useState<CanvasViewport>({
		x: 120,
		y: 120,
		zoom: 1,
	});
	const [name, setName] = useState("");
	const [selectedNodeId, setSelectedNodeId] = useState<string | null>(null);
	const [selectedEdgeId, setSelectedEdgeId] = useState<string | null>(null);
	const [notePickerOpen, setNotePickerOpen] = useState(false);
	const [noteSearch, setNoteSearch] = useState("");
	const [dirty, setDirty] = useState(false);
	const [error, setError] = useState<string | null>(null);

	const [connecting, setConnecting] = useState<{
		fromNode: string;
		fromSide: CanvasSide;
		mouseX: number;
		mouseY: number;
	} | null>(null);

	const boardRef = useRef<HTMLDivElement | null>(null);
	const notePickerInputRef = useRef<HTMLInputElement | null>(null);
	const dirtyRef = useRef(false);
	const deletingRef = useRef(false);
	const saveInFlightRef = useRef(false);
	const mountedRef = useRef(true);
	const canvasRef = useRef<CanvasDetail | null>(null);
	const nameRef = useRef("");
	const nodesRef = useRef<CanvasNode[]>([]);
	const edgesRef = useRef<CanvasEdge[]>([]);
	const viewportRef = useRef<CanvasViewport>({ x: 120, y: 120, zoom: 1 });
	const flushSaveCanvasRef = useRef(flushSaveCanvas);

	const markDirty = useCallback(() => {
		dirtyRef.current = true;
		setDirty(true);
	}, []);

	const applyName = useCallback(
		(next: string) => {
			nameRef.current = next;
			setName(next);
			markDirty();
		},
		[markDirty],
	);

	const applyNodes = useCallback(
		(updater: CanvasNode[] | ((prev: CanvasNode[]) => CanvasNode[])) => {
			const next =
				typeof updater === "function" ? updater(nodesRef.current) : updater;
			nodesRef.current = next;
			setNodes(next);
		},
		[],
	);

	const applyEdges = useCallback(
		(updater: CanvasEdge[] | ((prev: CanvasEdge[]) => CanvasEdge[])) => {
			const next =
				typeof updater === "function" ? updater(edgesRef.current) : updater;
			edgesRef.current = next;
			setEdges(next);
		},
		[],
	);

	const applyViewport = useCallback(
		(updater: CanvasViewport | ((prev: CanvasViewport) => CanvasViewport)) => {
			const next =
				typeof updater === "function" ? updater(viewportRef.current) : updater;
			viewportRef.current = next;
			setViewport(next);
		},
		[],
	);

	useEffect(() => {
		dirtyRef.current = dirty;
	}, [dirty]);

	useEffect(() => {
		canvasRef.current = canvas;
	}, [canvas]);

	useEffect(() => {
		flushSaveCanvasRef.current = flushSaveCanvas;
	}, [flushSaveCanvas]);

	// Flush pending dirty canvas edits via VaultProvider when navigating away or unmounting.
	useEffect(() => {
		mountedRef.current = true;
		deletingRef.current = false;
		return () => {
			mountedRef.current = false;
			if (
				dirtyRef.current &&
				!deletingRef.current &&
				canvasRef.current &&
				canvasRef.current.id === canvasId
			) {
				const current = canvasRef.current;
				dirtyRef.current = false;
				flushSaveCanvasRef.current({
					id: current.id,
					space: current.space,
					name: nameRef.current.trim() || "Untitled Canvas",
					nodes: nodesRef.current,
					edges: edgesRef.current,
					viewport: viewportRef.current,
				});
			}
		};
	}, [canvasId]);

	useEffect(() => {
		if (notePickerOpen) notePickerInputRef.current?.focus();
	}, [notePickerOpen]);

	const dragRef = useRef<
		| {
				kind: "pan";
				startX: number;
				startY: number;
				origX: number;
				origY: number;
		  }
		| {
				kind: "move";
				nodeId: string;
				startX: number;
				startY: number;
				origX: number;
				origY: number;
		  }
		| {
				kind: "resize";
				nodeId: string;
				startX: number;
				startY: number;
				origW: number;
				origH: number;
		  }
		| null
	>(null);

	useEffect(() => {
		let cancelled = false;
		void overlap(async (ctx) => {
			try {
				const loaded = await api.plain.getCanvas({ id: canvasId }, ctx);
				if (cancelled) return;
				setCanvas(loaded);
				canvasRef.current = loaded;
				if (!dirtyRef.current) {
					nodesRef.current = loaded.nodes;
					edgesRef.current = loaded.edges;
					viewportRef.current = loaded.viewport;
					nameRef.current = loaded.name;
					setNodes(loaded.nodes);
					setEdges(loaded.edges);
					setViewport(loaded.viewport);
					setName(loaded.name);
				}
				setError(null);
			} catch (err) {
				if (!cancelled) {
					setError(err instanceof Error ? err.message : "Canvas not found");
				}
			}
		});
		return () => {
			cancelled = true;
		};
	}, [api, canvasId, overlap, revision]);

	const persist = useCallback(
		async (
			initialName: string,
			initialNodes: CanvasNode[],
			initialEdges: CanvasEdge[],
			initialViewport: CanvasViewport,
		) => {
			if (saveInFlightRef.current || !canvasRef.current || deletingRef.current)
				return;
			saveInFlightRef.current = true;
			await overlap(async (ctx) => {
				try {
					let nextName = initialName;
					let nextNodes = initialNodes;
					let nextEdges = initialEdges;
					let nextViewport = initialViewport;
					while (true) {
						const current = canvasRef.current;
						if (!current || deletingRef.current) break;
						const saved = await api.plain.saveCanvas(
							{
								id: current.id,
								space: current.space,
								name: nextName.trim() || "Untitled Canvas",
								nodes: nextNodes,
								edges: nextEdges,
								viewport: nextViewport,
							},
							ctx,
						);
						if (!mountedRef.current || deletingRef.current) return;
						setCanvas(saved);
						canvasRef.current = saved;
						if (
							nameRef.current === nextName &&
							nodesRef.current === nextNodes &&
							edgesRef.current === nextEdges &&
							viewportRef.current === nextViewport
						) {
							setDirty(false);
							dirtyRef.current = false;
							setError(null);
							break;
						}
						setDirty(true);
						dirtyRef.current = true;
						nextName = nameRef.current;
						nextNodes = nodesRef.current;
						nextEdges = edgesRef.current;
						nextViewport = viewportRef.current;
					}
				} catch (err) {
					if (!mountedRef.current) return;
					setError(
						err instanceof Error ? err.message : "Could not save canvas",
					);
				} finally {
					saveInFlightRef.current = false;
				}
			});
		},
		[api, overlap],
	);

	// Autosave canvas edits
	useEffect(() => {
		if (!dirty || !canvas) return;
		const timer = setTimeout(() => {
			void persist(name, nodes, edges, viewport);
		}, 500);
		return () => clearTimeout(timer);
	}, [canvas, dirty, edges, name, nodes, persist, viewport]);

	// Wheel zoom
	useEffect(() => {
		const el = boardRef.current;
		if (!el) return;
		const onWheel = (e: WheelEvent) => {
			e.preventDefault();
			const rect = el.getBoundingClientRect();
			const mx = e.clientX - rect.left;
			const my = e.clientY - rect.top;
			applyViewport((vp) => {
				const factor = e.deltaY < 0 ? 1.1 : 0.91;
				const zoom = Math.max(0.25, Math.min(2.5, vp.zoom * factor));
				const wx = (mx - vp.x) / vp.zoom;
				const wy = (my - vp.y) / vp.zoom;
				return {
					x: mx - wx * zoom,
					y: my - wy * zoom,
					zoom,
				};
			});
			markDirty();
		};
		el.addEventListener("wheel", onWheel, { passive: false });
		return () => el.removeEventListener("wheel", onWheel);
	}, [applyViewport, markDirty]);

	const toBoard = (clientX: number, clientY: number) => {
		const rect = boardRef.current?.getBoundingClientRect();
		if (!rect) return { x: 0, y: 0 };
		return {
			x: (clientX - rect.left - viewport.x) / viewport.zoom,
			y: (clientY - rect.top - viewport.y) / viewport.zoom,
		};
	};

	const fitCanvas = () => {
		const el = boardRef.current;
		if (!el || nodes.length === 0) {
			applyViewport({ x: 100, y: 100, zoom: 1 });
			return;
		}
		let minX = Infinity;
		let minY = Infinity;
		let maxX = -Infinity;
		let maxY = -Infinity;
		for (const n of nodes) {
			minX = Math.min(minX, n.x);
			minY = Math.min(minY, n.y);
			maxX = Math.max(maxX, n.x + n.w);
			maxY = Math.max(maxY, n.y + n.h);
		}
		const pad = 64;
		const bw = Math.max(1, el.clientWidth - pad * 2);
		const bh = Math.max(1, el.clientHeight - pad * 2);
		const zoom = Math.max(
			0.3,
			Math.min(
				1.25,
				Math.min(
					bw / Math.max(200, maxX - minX),
					bh / Math.max(200, maxY - minY),
				),
			),
		);
		applyViewport({
			x: pad - minX * zoom + (bw - (maxX - minX) * zoom) / 2,
			y: pad - minY * zoom + (bh - (maxY - minY) * zoom) / 2,
			zoom,
		});
		markDirty();
	};

	const addNode = (partial: Omit<CanvasNode, "id" | "x" | "y">) => {
		const el = boardRef.current;
		const centerX = el
			? (el.clientWidth / 2 - viewport.x) / viewport.zoom - partial.w / 2
			: 0;
		const centerY = el
			? (el.clientHeight / 2 - viewport.y) / viewport.zoom - partial.h / 2
			: 0;
		const jitter = (nodes.length % 5) * 22;
		const created: CanvasNode = {
			...partial,
			id: `c-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
			x: Math.round(centerX + jitter),
			y: Math.round(centerY + jitter),
		};
		applyNodes((prev) => [...prev, created]);
		setSelectedNodeId(created.id);
		setSelectedEdgeId(null);
		markDirty();
	};

	const updateNode = (id: string, patch: Partial<CanvasNode>) => {
		applyNodes((prev) =>
			prev.map((n) => (n.id === id ? { ...n, ...patch } : n)),
		);
		markDirty();
	};

	const removeSelected = () => {
		if (selectedNodeId) {
			applyNodes((prev) => prev.filter((n) => n.id !== selectedNodeId));
			applyEdges((prev) =>
				prev.filter(
					(e) => e.fromNode !== selectedNodeId && e.toNode !== selectedNodeId,
				),
			);
			setSelectedNodeId(null);
			markDirty();
		} else if (selectedEdgeId) {
			applyEdges((prev) => prev.filter((e) => e.id !== selectedEdgeId));
			setSelectedEdgeId(null);
			markDirty();
		}
	};

	const handleBoardPointerDown = (e: ReactPointerEvent<HTMLDivElement>) => {
		if (e.target !== e.currentTarget) return;
		setSelectedNodeId(null);
		setSelectedEdgeId(null);
		dragRef.current = {
			kind: "pan",
			startX: e.clientX,
			startY: e.clientY,
			origX: viewport.x,
			origY: viewport.y,
		};
		e.currentTarget.setPointerCapture(e.pointerId);
	};

	const handleBoardPointerMove = (e: ReactPointerEvent<HTMLDivElement>) => {
		if (connecting) {
			const pt = toBoard(e.clientX, e.clientY);
			setConnecting((prev) =>
				prev ? { ...prev, mouseX: pt.x, mouseY: pt.y } : null,
			);
			return;
		}
		const drag = dragRef.current;
		if (!drag) return;
		if (drag.kind === "pan") {
			applyViewport((vp) => ({
				...vp,
				x: drag.origX + (e.clientX - drag.startX),
				y: drag.origY + (e.clientY - drag.startY),
			}));
			return;
		}
		const dx = (e.clientX - drag.startX) / viewport.zoom;
		const dy = (e.clientY - drag.startY) / viewport.zoom;
		if (drag.kind === "move") {
			applyNodes((prev) =>
				prev.map((n) =>
					n.id === drag.nodeId
						? {
								...n,
								x: Math.round(drag.origX + dx),
								y: Math.round(drag.origY + dy),
							}
						: n,
				),
			);
		} else if (drag.kind === "resize") {
			applyNodes((prev) =>
				prev.map((n) =>
					n.id === drag.nodeId
						? {
								...n,
								w: Math.max(140, Math.round(drag.origW + dx)),
								h: Math.max(80, Math.round(drag.origH + dy)),
							}
						: n,
				),
			);
		}
	};

	const handleBoardPointerUp = () => {
		if (dragRef.current) {
			dragRef.current = null;
			markDirty();
		}
		if (connecting) {
			setConnecting(null);
		}
	};

	const finishConnect = (toNode: string, toSide: CanvasSide) => {
		if (!connecting || connecting.fromNode === toNode) {
			setConnecting(null);
			return;
		}
		const edge: CanvasEdge = {
			id: `e-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 5)}`,
			fromNode: connecting.fromNode,
			fromSide: connecting.fromSide,
			toNode,
			toSide,
		};
		applyEdges((prev) => [...prev, edge]);
		setConnecting(null);
		markDirty();
	};

	const nodeMap = useMemo(() => new Map(nodes.map((n) => [n.id, n])), [nodes]);
	const noteLookup = useMemo(() => {
		const map = new Map(Object.entries(canvas?.resolvedNotes ?? {}));
		for (const n of overview?.notes ?? []) {
			if (!map.has(n.id)) map.set(n.id, n);
		}
		return map;
	}, [canvas?.resolvedNotes, overview?.notes]);

	const pickerNotes = useMemo(() => {
		const q = noteSearch.trim().toLowerCase();
		return (overview?.notes ?? [])
			.filter(
				(n) =>
					!q ||
					n.title.toLowerCase().includes(q) ||
					n.path.toLowerCase().includes(q),
			)
			.slice(0, 14);
	}, [noteSearch, overview?.notes]);

	const selectedNode = selectedNodeId ? nodeMap.get(selectedNodeId) : undefined;

	if (error && !canvas) {
		return (
			<div className={styles["centerEmpty"]}>
				<ErrorLine text={error} />
			</div>
		);
	}

	return (
		<div className={styles["canvasWorkspace"]}>
			<header className={styles["canvasToolbar"]}>
				<div className={styles["canvasToolbarLeft"]}>
					<button
						className={styles["ghostBtnSmall"]}
						onClick={() => go({ kind: "canvases" })}
						type="button"
					>
						All canvases
					</button>
					<input
						aria-label="Canvas title"
						className={styles["canvasNameInput"]}
						onChange={(e) => applyName(e.target.value)}
						value={name}
					/>
					<span className={styles["saveStatus"]}>
						{dirty ? "Saving…" : "Saved"}
					</span>
				</div>

				<div className={styles["canvasToolbarRight"]}>
					<button
						className={styles["secondaryBtnSmall"]}
						onClick={() => setNotePickerOpen((v) => !v)}
						type="button"
					>
						<DescriptionIcon />
						<span>+ Note card</span>
					</button>
					<button
						className={styles["secondaryBtnSmall"]}
						onClick={() =>
							addNode({
								kind: "text",
								w: 240,
								h: 140,
								color: "amber",
								text: "",
							})
						}
						type="button"
					>
						<AddIcon />
						<span>+ Sticky</span>
					</button>
					<button
						className={styles["secondaryBtnSmall"]}
						onClick={() =>
							addNode({
								kind: "group",
								w: 440,
								h: 320,
								color: "violet",
								label: "Group",
							})
						}
						type="button"
					>
						<LayersIcon />
						<span>+ Group</span>
					</button>
					<button
						aria-label="Fit canvas"
						className={styles["iconBtn"]}
						onClick={fitCanvas}
						title="Fit to view"
						type="button"
					>
						<CompressIcon />
					</button>
					<button
						aria-label="Delete canvas"
						className={styles["iconBtn"]}
						onClick={() => {
							deletingRef.current = true;
							dirtyRef.current = false;
							setDirty(false);
							void overlap(async (ctx) => {
								try {
									await api.plain.deleteCanvas({ id: canvasId }, ctx);
									go({ kind: "canvases" });
								} catch (err) {
									deletingRef.current = false;
									if (mountedRef.current) {
										setError(
											err instanceof Error
												? err.message
												: "Could not delete canvas",
										);
									}
								}
							});
						}}
						title="Delete canvas"
						type="button"
					>
						<DeleteIcon />
					</button>
				</div>
			</header>

			{/* Selection bar for color & delete */}
			{selectedNode || selectedEdgeId ? (
				<div className={styles["canvasSelectionBar"]}>
					{selectedNode ? (
						<div className={styles["colorSwatches"]}>
							{COLOR_KEYS.map((col) => (
								<button
									aria-label={`Color ${col}`}
									className={styles["swatchBtn"]}
									data-active={
										(selectedNode.color ?? "default") === col
											? "true"
											: undefined
									}
									key={col}
									onClick={() => updateNode(selectedNode.id, { color: col })}
									style={{ background: CANVAS_CARD_COLORS[col].dot }}
									type="button"
								/>
							))}
						</div>
					) : null}
					<button
						className={styles["dangerBtnSmall"]}
						onClick={removeSelected}
						type="button"
					>
						Remove selected
					</button>
				</div>
			) : null}

			{/* Floating note picker popover */}
			{notePickerOpen ? (
				<div className={styles["canvasNotePicker"]}>
					<input
						className={styles["filterInput"]}
						onChange={(e) => setNoteSearch(e.target.value)}
						placeholder="Pick a note to pin…"
						ref={notePickerInputRef}
						type="search"
						value={noteSearch}
					/>
					<div className={styles["pickerList"]}>
						{pickerNotes.map((n) => (
							<button
								className={styles["wikiOption"]}
								key={n.id}
								onClick={() => {
									addNode({
										kind: "note",
										noteId: n.id,
										w: 260,
										h: 140,
										color: "default",
									});
									setNotePickerOpen(false);
									setNoteSearch("");
								}}
								type="button"
							>
								<span>{n.title}</span>
								<span className={styles["wikiOptionMeta"]}>
									{n.spaceName} · {n.path}
								</span>
							</button>
						))}
					</div>
				</div>
			) : null}

			{/* Infinite dot-grid spatial surface */}
			<div
				className={styles["canvasBoard"]}
				onPointerDown={handleBoardPointerDown}
				onPointerMove={handleBoardPointerMove}
				onPointerUp={handleBoardPointerUp}
				ref={boardRef}
				style={{
					backgroundPosition: `${viewport.x}px ${viewport.y}px`,
					backgroundSize: `${24 * viewport.zoom}px ${24 * viewport.zoom}px`,
				}}
			>
				<div
					className={styles["canvasWorld"]}
					style={{
						transform: `translate(${viewport.x}px, ${viewport.y}px) scale(${viewport.zoom})`,
					}}
				>
					{/* SVG Bezier edges */}
					<svg className={styles["canvasEdgesSvg"]}>
						<defs>
							<marker
								id="vault-arrow"
								markerHeight="8"
								markerWidth="8"
								orient="auto"
								refX="7"
								refY="4"
							>
								<path d="M 0 0 L 8 4 L 0 8 z" fill="currentColor" />
							</marker>
						</defs>
						{edges.map((edge) => {
							const fromNode = nodeMap.get(edge.fromNode);
							const toNode = nodeMap.get(edge.toNode);
							if (!fromNode || !toNode) return null;
							const fromPt = anchorPoint(fromNode, edge.fromSide);
							const toPt = anchorPoint(toNode, edge.toSide);
							const d = bezierPath(fromPt, edge.fromSide, toPt, edge.toSide);
							const selected = edge.id === selectedEdgeId;
							return (
								<path
									className={styles["canvasEdgePath"]}
									d={d}
									data-selected={selected ? "true" : undefined}
									key={edge.id}
									markerEnd="url(#vault-arrow)"
									onClick={(e) => {
										e.stopPropagation();
										setSelectedEdgeId(edge.id);
										setSelectedNodeId(null);
									}}
								/>
							);
						})}
						{connecting
							? (() => {
									const fromNode = nodeMap.get(connecting.fromNode);
									if (!fromNode) return null;
									const fromPt = anchorPoint(fromNode, connecting.fromSide);
									const d = bezierPath(
										fromPt,
										connecting.fromSide,
										{ x: connecting.mouseX, y: connecting.mouseY },
										"left",
									);
									return <path className={styles["canvasEdgeDraft"]} d={d} />;
								})()
							: null}
					</svg>

					{/* Cards (render groups first so they sit behind note/text cards) */}
					{[...nodes]
						.sort((a, b) =>
							a.kind === "group" && b.kind !== "group"
								? -1
								: b.kind === "group" && a.kind !== "group"
									? 1
									: 0,
						)
						.map((node) => {
							const theme = CANVAS_CARD_COLORS[node.color ?? "default"];
							const selected = node.id === selectedNodeId;
							const linkedNote =
								node.kind === "note" && node.noteId
									? noteLookup.get(node.noteId)
									: undefined;
							return (
								<div
									className={
										node.kind === "group"
											? styles["canvasGroup"]
											: styles["canvasCard"]
									}
									data-selected={selected ? "true" : undefined}
									key={node.id}
									onPointerDown={(e) => {
										if (
											(e.target as HTMLElement).closest(
												"textarea, input, button, [data-port], [data-resize]",
											)
										) {
											setSelectedNodeId(node.id);
											setSelectedEdgeId(null);
											return;
										}
										e.stopPropagation();
										setSelectedNodeId(node.id);
										setSelectedEdgeId(null);
										dragRef.current = {
											kind: "move",
											nodeId: node.id,
											startX: e.clientX,
											startY: e.clientY,
											origX: node.x,
											origY: node.y,
										};
										boardRef.current?.setPointerCapture(e.pointerId);
									}}
									style={{
										left: node.x,
										top: node.y,
										width: node.w,
										height: node.h,
										borderColor: theme.border,
										background: theme.tint,
									}}
								>
									{node.kind === "group" ? (
										<input
											aria-label="Group label"
											className={styles["canvasGroupLabel"]}
											onChange={(e) =>
												updateNode(node.id, { label: e.target.value })
											}
											value={node.label ?? "Group"}
										/>
									) : null}

									{node.kind === "note" ? (
										<div
											className={styles["canvasNoteInner"]}
											onDoubleClick={() => {
												if (linkedNote) openNote(linkedNote.id);
											}}
										>
											<div className={styles["canvasNoteHeader"]}>
												<span className={styles["canvasNoteTitle"]}>
													{linkedNote?.title ?? "Missing note"}
												</span>
												{linkedNote ? (
													<button
														aria-label="Open note"
														className={styles["iconBtnTiny"]}
														onClick={() => openNote(linkedNote.id)}
														title="Open note"
														type="button"
													>
														<OpenInNewIcon />
													</button>
												) : null}
											</div>
											{linkedNote?.description ? (
												<p className={styles["canvasNoteDesc"]}>
													{linkedNote.description}
												</p>
											) : null}
											{linkedNote ? (
												<div className={styles["canvasNoteFoot"]}>
													<span>{linkedNote.spaceName}</span>
													{linkedNote.tags.slice(0, 2).map((tg) => (
														<span key={tg}>#{tg}</span>
													))}
												</div>
											) : null}
										</div>
									) : null}

									{node.kind === "text" ? (
										<textarea
											aria-label="Sticky card text"
											className={styles["canvasTextArea"]}
											onChange={(e) =>
												updateNode(node.id, { text: e.target.value })
											}
											placeholder="Write a card note…"
											value={node.text ?? ""}
										/>
									) : null}

									{/* 4 edge connection ports */}
									{(["top", "right", "bottom", "left"] as const).map((side) => (
										<button
											aria-label={`Connect from ${side}`}
											className={styles["canvasPort"]}
											data-port={side}
											key={side}
											onPointerDown={(e) => {
												e.stopPropagation();
												const pt = anchorPoint(node, side);
												setConnecting({
													fromNode: node.id,
													fromSide: side,
													mouseX: pt.x,
													mouseY: pt.y,
												});
											}}
											onPointerUp={(e) => {
												e.stopPropagation();
												finishConnect(node.id, side);
											}}
											type="button"
										/>
									))}

									{/* Bottom-right resize handle */}
									<div
										className={styles["canvasResizeHandle"]}
										data-resize="true"
										onPointerDown={(e) => {
											e.stopPropagation();
											dragRef.current = {
												kind: "resize",
												nodeId: node.id,
												startX: e.clientX,
												startY: e.clientY,
												origW: node.w,
												origH: node.h,
											};
											boardRef.current?.setPointerCapture(e.pointerId);
										}}
									/>
								</div>
							);
						})}
				</div>
				<div className={styles["canvasZoomBadge"]}>
					{Math.round(viewport.zoom * 100)}%
				</div>
			</div>
		</div>
	);
}
