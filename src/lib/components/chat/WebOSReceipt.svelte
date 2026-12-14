<script context="module" lang="ts">
	import { readable } from 'svelte/store';
	type Turn = {
		turn: string;
		message?: string;
		cc: number;
		pending: boolean;
		requests: Record<string, any>[];
		transfers: Record<string, any>[];
	};
	const feeds = new Map<string, ReturnType<typeof createFeed>>();
	function createFeed(chat: string) {
		return readable<Turn[] | null | undefined>(undefined, (set) => {
			const controller = new AbortController();
			let timer: ReturnType<typeof setTimeout>;
			async function refresh() {
				let delay = 15000;
				try {
					const res = await fetch('/webos/receipts/' + encodeURIComponent(chat), {
						headers: { Authorization: 'Bearer ' + localStorage.token },
						cache: 'no-store',
						signal: controller.signal
					});
					if (!res.ok) throw new Error();
					const { turns } = await res.json();
					if (turns.some((t: Turn) => t.pending)) delay = 2000;
					set(turns);
				} catch {
					set(null);
				}
				if (!controller.signal.aborted) timer = setTimeout(refresh, delay);
			}
			const update = () => {
				clearTimeout(timer);
				timer = setTimeout(refresh, 300);
			};
			window.addEventListener('webos-reply', update);
			update();
			return () => {
				controller.abort();
				clearTimeout(timer);
				window.removeEventListener('webos-reply', update);
				feeds.delete(chat);
			};
		});
	}
	function feed(chat: string) {
		if (!chat || typeof window === 'undefined' || !localStorage.webosOwner) return readable(undefined);
		if (!feeds.has(chat)) feeds.set(chat, createFeed(chat));
		return feeds.get(chat)!;
	}
	const labels = {
		evaluated: 'Fresh input', resident: 'Resident cache', host_ram: 'RAM load',
		local_disk: 'Disk load', accepted: 'Output'
	};
</script>

<script lang="ts">
	export let chat: string;
	export let message = '';
	export let done = false;
	$: store = feed(chat);
	$: turn = $store?.find((t) => t.message === message);
	$: if (done && message && typeof window !== 'undefined' && localStorage.webosOwner)
		window.dispatchEvent(new Event('webos-reply'));
</script>

{#if $store === null && !message}
	<span class="text-xs">Receipts unavailable</span>
{:else if $store && !message}
	<span class="text-xs whitespace-nowrap tabular-nums" title="Includes all replies and branches">
		Chat · {$store.reduce((sum, t) => sum + t.cc, 0).toLocaleString()} CC{$store.some((t) => t.pending) ? ' + pending' : ''}
	</span>
{:else if turn}
	<details class="mt-2 text-xs text-base-600 dark:text-base-300 tabular-nums">
		<summary class="cursor-pointer py-1">
			{[...new Set(turn.requests.map((r) => r.worker || r.model))].join(', ')}
			· {turn.cc.toLocaleString()} CC{turn.pending ? ' + pending' : ''}
		</summary>
		<div class="p-3 rounded-xl border border-base-200 dark:border-base-800 max-w-md">
			{#each turn.requests as r}
				<p>{r.worker || r.model} · {r.pending ? 'Pending' : r.status} · {r.cc} CC</p>
				<table class="w-full my-2 text-right">
					<thead><tr><th class="text-left">Usage</th><th>Tokens</th><th>CC / 1K</th></tr></thead>
					<tbody>
						{#each Object.entries(labels) as [key, label]}
							<tr><td class="text-left">{label}</td><td>{r[key] ?? '—'}</td><td>{r[key + '_rate'] ?? '—'}</td></tr>
						{/each}
					</tbody>
				</table>
				<small class="break-all">{r.tariff ?? ''} {r.id ?? ''}</small>
			{/each}
			{#each turn.transfers as move}
				<p>{move.source_host} → {move.target_host} · {(move.payload_bytes / 1048576).toFixed(2)} MiB · {move.status} · {move.cc} CC</p>
			{:else}
				<p>Transfers · 0 CC</p>
			{/each}
			<strong>Settled · {turn.cc} CC</strong>
		</div>
	</details>
{/if}
