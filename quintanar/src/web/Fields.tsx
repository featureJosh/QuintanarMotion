import React, {useEffect, useState} from 'react';

export const NumField: React.FC<{
	label: string;
	value: number | undefined;
	onCommit: (n: number) => void;
	step?: number;
	disabled?: boolean;
	fallback?: number;
}> = ({label, value, onCommit, step = 1, disabled, fallback}) => {
	const shown = value ?? fallback ?? 0;
	const [draft, setDraft] = useState(String(shown));
	useEffect(() => setDraft(String(shown)), [shown]);
	const commit = () => {
		const n = Number(draft);
		if (draft.trim() !== '' && Number.isFinite(n) && n !== value) onCommit(n);
		else setDraft(String(shown));
	};
	return (
		<label className="field">
			<span>{label}</span>
			<input
				type="number"
				step={step}
				value={draft}
				disabled={disabled}
				onChange={(e) => setDraft(e.target.value)}
				onBlur={commit}
				onKeyDown={(e) => e.key === 'Enter' && (e.target as HTMLInputElement).blur()}
			/>
		</label>
	);
};

export const TextField: React.FC<{
	label: string;
	value: string | undefined;
	onCommit: (s: string) => void;
	multiline?: boolean;
	disabled?: boolean;
	placeholder?: string;
}> = ({label, value, onCommit, multiline, disabled, placeholder}) => {
	const shown = value ?? '';
	const [draft, setDraft] = useState(shown);
	useEffect(() => setDraft(shown), [shown]);
	const commit = () => {
		if (draft !== shown) onCommit(draft);
	};
	return (
		<label className="field wide">
			<span>{label}</span>
			{multiline ? (
				<textarea
					rows={3}
					value={draft}
					disabled={disabled}
					placeholder={placeholder}
					onChange={(e) => setDraft(e.target.value)}
					onBlur={commit}
				/>
			) : (
				<input
					type="text"
					value={draft}
					disabled={disabled}
					placeholder={placeholder}
					onChange={(e) => setDraft(e.target.value)}
					onBlur={commit}
					onKeyDown={(e) => e.key === 'Enter' && (e.target as HTMLInputElement).blur()}
				/>
			)}
		</label>
	);
};

export const ColorField: React.FC<{
	label: string;
	value: string | undefined;
	onCommit: (s: string) => void;
	disabled?: boolean;
}> = ({label, value, onCommit, disabled}) => {
	const shown = value ?? '';
	const [draft, setDraft] = useState(shown);
	useEffect(() => setDraft(shown), [shown]);
	const hex = /^#[0-9a-fA-F]{6}$/.test(draft) ? draft : '#000000';
	const commit = (v: string) => {
		if (v !== shown) onCommit(v);
	};
	return (
		<label className="field wide color">
			<span>{label}</span>
			<div className="row">
				<input
					type="color"
					value={hex}
					disabled={disabled}
					onChange={(e) => setDraft(e.target.value)}
					onBlur={(e) => commit(e.target.value)}
				/>
				<input
					type="text"
					value={draft}
					disabled={disabled}
					onChange={(e) => setDraft(e.target.value)}
					onBlur={() => commit(draft)}
					onKeyDown={(e) => e.key === 'Enter' && (e.target as HTMLInputElement).blur()}
				/>
			</div>
		</label>
	);
};

export const SelectField: React.FC<{
	label: string;
	value: string;
	options: string[];
	onCommit: (s: string) => void;
	disabled?: boolean;
}> = ({label, value, options, onCommit, disabled}) => (
	<label className="field">
		<span>{label}</span>
		<select value={value} disabled={disabled} onChange={(e) => onCommit(e.target.value)}>
			{options.map((o) => (
				<option key={o} value={o}>
					{o}
				</option>
			))}
		</select>
	</label>
);

export const CopyBox: React.FC<{text: string}> = ({text}) => {
	const [done, setDone] = useState(false);
	const copy = async () => {
		try {
			await navigator.clipboard.writeText(text);
			setDone(true);
			setTimeout(() => setDone(false), 1500);
		} catch {
			// clipboard unavailable (plain http): the text is selectable below
		}
	};
	return (
		<div className="copybox">
			<pre onClick={(e) => {
				const r = document.createRange();
				r.selectNodeContents(e.currentTarget);
				const s = window.getSelection();
				s?.removeAllRanges();
				s?.addRange(r);
			}}>{text}</pre>
			<button onClick={copy}>{done ? 'Copied' : 'Copy'}</button>
		</div>
	);
};
