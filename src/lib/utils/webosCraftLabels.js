// Only display names live here. The broker, call arguments and audit records keep
// the original identifiers. A completed tool call does not prove an edit or a save.
const steps = new Map([
	['webos_wordcraft_read_document', ['WordCraft', 'Read text']],
	['webos_wordcraft_insert_text', ['WordCraft', 'Insert text']],
	['webos_wordcraft_format_selection', ['WordCraft', 'Format selected text']],
	['webos_wordcraft_select_text', ['WordCraft', 'Select text']],
	['webos_wordcraft_move_cursor', ['WordCraft', 'Move the cursor']],
	['webos_wordcraft_word_history', ['WordCraft', 'Undo or redo']],
	['webos_gridcraft_grid_read_cells', ['GridCraft', 'Read cells']],
	['webos_gridcraft_grid_set_cell', ['GridCraft', 'Enter a value']],
	['webos_gridcraft_grid_set_cells', ['GridCraft', 'Fill cells']],
	['webos_gridcraft_grid_format_cells', ['GridCraft', 'Format cells']],
	['webos_gridcraft_grid_select_cells', ['GridCraft', 'Select cells']],
	['webos_gridcraft_grid_history', ['GridCraft', 'Undo or redo']],
	['webos_pdfcraft_pdf_inspect_pages', ['PdfCraft', 'Check page details']],
	['webos_pdfcraft_pdf_go_to_page', ['PdfCraft', 'Go to a page']],
	['webos_pdfcraft_pdf_rotate_page', ['PdfCraft', 'Rotate a page']],
	['webos_pdfcraft_pdf_history', ['PdfCraft', 'Undo or redo']],
	['webos_notebook_notebook_read', ['Python Notebook', 'Read the cell']],
	['webos_notebook_notebook_write', ['Python Notebook', 'Edit the cell']],
	['webos_notebook_notebook_run', ['Python Notebook', 'Run the cell']],
	['webos_notebook_notebook_output', ['Python Notebook', 'Read output']],
	['webos_terminal_arm64_terminal_send', ['Terminal (ARM64)', 'Send input']],
	['webos_terminal_arm64_terminal_read', ['Terminal (ARM64)', 'Read the screen']]
]);

export function craftLabel(attributes) {
	if (attributes?.tool_type !== 'webos') return '';
	const step = steps.get(attributes.name);
	return step && attributes.tool_id === 'webos:' + attributes.name ? step.join(' · ') : '';
}

// Keep the sequence visible on small screens without repeating the app name.
export function craftSummary(tokens) {
	const actions = [];
	let app;
	for (const token of tokens) {
		if (token.attributes?.type !== 'tool_calls') continue;
		if (token.view || !craftLabel(token.attributes)) return '';
		const [name, action] = steps.get(token.attributes.name);
		if (app && app !== name) return '';
		app = name;
		actions.push(action);
	}
	return app ? app + ' · ' + actions.join(', ') : '';
}
