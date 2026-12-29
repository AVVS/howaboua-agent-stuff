import { PI_WORKSPACE, type SessionId } from "@earendil-works/pi-roam/v1";
import { SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import {
	CheckIcon,
	CloseIcon,
	ErrorLine,
	PageConnection,
	plugin,
	useAction,
	useHeld,
	useMe,
	useMessages,
	usePageSlot,
	useRegistry,
	useRolePlaces,
	type Access,
} from "@earendil-works/pi-roam/v1/web";
import { useMainConversation } from "@earendil-works/pi-roam/v1/web/sessions";
import { useEffectEvent, useLayoutEffect, useRef, useState } from "react";
import {
	VoiceChannel,
	type VoiceControlsSettings,
	type VoiceEvent,
} from "../contract.ts";
import { startVoice, type VoiceHandle } from "../media.ts";
import { voicePlugin } from "../plugin.ts";
import type { DraftDictationProps } from "../shared/roam-voice/dictation.ts";
import { useCalling } from "./call.tsx";
import { messages } from "./commands.ts";
import { AudioIcon, VoiceButton } from "./icons.tsx";
import styles from "./controls.module.css";

const source = plugin(voicePlugin.name).pageSlot<SessionId | null>(
	"dictation-source",
	{ initial: null },
);

export function DraftControl(props: DraftDictationProps) {
	const me = useMe();
	const connection = useRegistry(PageConnection);
	const calling = useCalling();
	const [open, setOpen] = useState(false);
	const { t } = useMessages(messages);
	if (me?.kind !== "person" || connection !== "connected" || calling)
		return null;
	return open ? (
		<Source
			key={me.person}
			{...props}
			person={me.person}
			close={() => setOpen(false)}
		/>
	) : (
		<VoiceButton label={t("dictate")} onClick={() => setOpen(true)}>
			<AudioIcon kind="mic" />
		</VoiceButton>
	);
}

function Source({
	person,
	close,
	...props
}: DraftDictationProps & { person: string; close: () => void }) {
	const { t } = useMessages(messages);
	const places = useRolePlaces(PI_WORKSPACE, {});
	const [remembered, remember] = usePageSlot(source, person);
	const [selected, select] = useState(remembered);
	const [busy, setBusy] = useState(false);
	const sessions =
		places.kind === "ready"
			? places.rows
					.filter(
						(row) =>
							row.kind === SessionWorkspace.name && row.role !== "viewer",
					)
					.sort(
						(a, b) =>
							(b.activity?.touchedAt ?? 0) - (a.activity?.touchedAt ?? 0),
					)
			: [];
	const chosen = sessions.find((row) => row.workspace === selected);
	return (
		<>
			<select
				className={styles["source"]}
				aria-label={t("source")}
				title={t("source")}
				disabled={busy}
				value={chosen?.workspace ?? ""}
				onChange={(event) => {
					const row = sessions.find(
						(item) => item.workspace === event.target.value,
					);
					if (row) {
						const id = row.workspace as SessionId;
						select(id);
						remember(id);
					}
				}}
			>
				<option disabled value="">
					{t("source")}
				</option>
				{sessions.map((row) => (
					<option key={row.workspace} value={row.workspace}>
						{[
							row.name || t("unnamed"),
							...row.path.slice(1, -1).map((part) => part.name),
							row.activity &&
								new Date(row.activity.madeAt).toLocaleString(undefined, {
									dateStyle: "short",
									timeStyle: "short",
								}),
						]
							.filter(Boolean)
							.join(" · ")}
					</option>
				))}
			</select>
			{chosen && selected ? (
				<Session
					key={selected}
					session={selected}
					{...props}
					onActive={(active) => {
						setBusy(active);
						props.onActive(active);
					}}
				/>
			) : places.kind !== "loading" && (selected || !sessions.length) ? (
				<ErrorLine text={t("unavailable")} />
			) : null}
			{!busy && (
				<VoiceButton label={t("dismiss")} onClick={close}>
					<CloseIcon />
				</VoiceButton>
			)}
		</>
	);
}

function freshChannel() {
	return crypto.getRandomValues(new Uint32Array(4)).join("-");
}
function Session({
	session,
	...props
}: DraftDictationProps & { session: SessionId }) {
	const { t } = useMessages(messages);
	const main = useMainConversation(session);
	const [call, renew] = useState(freshChannel);
	const [error, setError] = useState<string>();
	const channel = useHeld(
		VoiceChannel,
		main.kind === "ready"
			? { session, conversation: main.main, call }
			: undefined,
		["controls"],
	);
	if (
		main.kind === "loading" ||
		(main.kind === "ready" && channel.kind === "loading")
	)
		return null;
	const send = channel.kind === "ready" ? channel.held.can.send : undefined;
	const settings = channel.kind === "ready" ? channel.held.data.controls : null;
	if (main.kind !== "ready" || !send || !settings)
		return <ErrorLine text={t("unavailable")} />;
	return (
		<>
			{error && <ErrorLine text={error} />}
			<Recorder
				key={call + main.main}
				{...props}
				send={send}
				settings={settings}
				end={(message) => {
					setError(message);
					renew(freshChannel());
				}}
			/>
		</>
	);
}

function Recorder({
	send,
	settings,
	onActive,
	insert,
	end,
}: DraftDictationProps & {
	send: Access<typeof VoiceChannel, "send">;
	settings: VoiceControlsSettings;
	end: (message?: string) => void;
}) {
	const { t } = useMessages(messages);
	const action = useAction(send);
	const active = useRef<VoiceHandle | undefined>(undefined);
	const [phase, setPhase] = useState<
		"connecting" | "recording" | "finishing"
	>();
	const [paused, setPaused] = useState(false);
	const [preview, setPreview] = useState("");
	const release = useEffectEvent(() => onActive(false));
	useLayoutEffect(
		() => () => {
			const handle = active.current;
			active.current = undefined;
			if (handle) {
				handle.close();
				release();
			}
		},
		[],
	);
	function receive(event: VoiceEvent) {
		if (!active.current) return;
		switch (event.type) {
			case "ready":
				setPhase((previous) =>
					previous === "finishing" ? previous : "recording",
				);
				break;
			case "paused":
				setPaused(event.paused);
				break;
			case "preview":
				setPreview(event.text);
				break;
			case "notice":
				setPreview(event.message);
				break;
			case "error":
				end(event.message);
				break;
			case "ended":
				end();
				break;
			case "final": {
				const text = event.text.trim();
				if (text) insert(text);
				end(text ? undefined : t("empty"));
				break;
			}
		}
	}
	function start() {
		if (active.current) return;
		try {
			active.current = startVoice(send, action, settings, "draft", receive);
			onActive(true);
			setPhase("connecting");
		} catch (reason) {
			end(reason instanceof Error ? reason.message : t("failed"));
		}
	}
	if (!phase)
		return (
			<VoiceButton label={t("dictate")} onClick={start}>
				<AudioIcon kind="mic" />
			</VoiceButton>
		);
	return (
		<>
			<output className={styles["detail"]}>{preview || t(phase)}</output>
			<output
				className={styles["indicator"]}
				data-state={phase === "recording" ? "dictation" : phase}
				aria-label={t(phase)}
			/>
			{paused && phase !== "finishing" && (
				<VoiceButton
					label={t("resume")}
					onClick={() => active.current?.resume()}
				>
					<AudioIcon kind="resume" />
				</VoiceButton>
			)}
			<VoiceButton label={t("abort")} onClick={() => end()}>
				<CloseIcon />
			</VoiceButton>
			{phase !== "finishing" && (
				<VoiceButton
					label={t("finish")}
					semantic="positive"
					onClick={() => {
						setPhase("finishing");
						active.current?.finish();
					}}
				>
					<CheckIcon />
				</VoiceButton>
			)}
		</>
	);
}
