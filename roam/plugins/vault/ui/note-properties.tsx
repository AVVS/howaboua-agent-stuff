import { EditIcon } from "@earendil-works/pi-roam/v1/web";
import { type RefObject, useEffect, useState } from "react";
import type { NoteDetail } from "../contract.ts";
import styles from "./vault.module.css";

// The hosted document exposes Edit only to writers. Reuse its live session:
// Vault's indexed properties are a lossy snapshot, never a write payload.
const edit = "button[data-markdown-documents-edit]:enabled";
const source = "[data-markdown-documents-editing] [data-text-editor]";

export function NoteProperties({
	note,
	stageRef,
	onEdit,
}: {
	readonly note: NoteDetail;
	readonly stageRef: RefObject<HTMLElement | null>;
	readonly onEdit: () => void;
}) {
	const [editable, setEditable] = useState(false);
	useEffect(() => {
		const stage = stageRef.current;
		if (!stage) return;
		const sync = () =>
			setEditable(Boolean(stage.querySelector(edit + ", " + source)));
		const observer = new MutationObserver(sync);
		observer.observe(stage, {
			childList: true,
			subtree: true,
			attributeFilter: ["disabled", "contenteditable"],
		});
		sync();
		return () => observer.disconnect();
	}, [stageRef, note.id]);

	function openSource() {
		const stage = stageRef.current;
		if (!stage) return;
		const button = stage.querySelector<HTMLButtonElement>(edit);
		if (!button && !stage.querySelector(source)) return;
		button?.click();
		onEdit();
		requestAnimationFrame(() => {
			if (stageRef.current !== stage) return;
			const editor = stage
				.querySelector(source)
				?.shadowRoot?.querySelector<HTMLElement>('[contenteditable="true"]');
			editor?.focus({ preventScroll: true });
			editor?.scrollIntoView({ block: "start" });
		});
	}

	const entries = Object.entries(note.properties);
	return (
		<>
			{editable ? (
				<button
					aria-label="Edit properties in source"
					title="Edit properties in source"
					className={styles["iconBtn"]}
					type="button"
					onClick={openSource}
				>
					<EditIcon />
				</button>
			) : null}
			{entries.length ? (
				<dl className={styles["propertiesGrid"]}>
					{entries.map(([key, value]) => (
						<div className={styles["propRow"]} key={key}>
							<dt className={styles["propKey"]}>{key}</dt>
							<dd className={styles["propVal"]}>{value}</dd>
						</div>
					))}
				</dl>
			) : (
				<div className={styles["mutedLine"]}>No properties</div>
			)}
		</>
	);
}
