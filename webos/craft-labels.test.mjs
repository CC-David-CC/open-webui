import test from 'node:test';
import assert from 'node:assert/strict';
import { craftLabel, craftSummary } from '../src/lib/utils/webosCraftLabels.js';

function call(name) {
	return { type: 'tool_calls', name, tool_type: 'webos', tool_id: 'webos:' + name };
}

test('only the 22 known actions get a display name from a matching WebOS tool', () => {
	for (const [app, actions, key = app.toLowerCase()] of [
		[
			'WordCraft',
			'read_document insert_text format_selection select_text move_cursor word_history'
		],
		[
			'GridCraft',
			'grid_read_cells grid_set_cell grid_set_cells grid_format_cells grid_select_cells grid_history'
		],
		['PdfCraft', 'pdf_inspect_pages pdf_go_to_page pdf_rotate_page pdf_history'],
		['Python Notebook', 'notebook_read notebook_write notebook_run notebook_output', 'notebook'],
		['Terminal (ARM64)', 'terminal_send terminal_read', 'terminal_arm64']
	]) {
		for (const action of actions.split(' ')) {
			const item = call('webos_' + key + '_' + action);
			assert.ok(craftLabel(item).startsWith(app + ' · '));
			assert.doesNotMatch(craftLabel(item), /webos_|_/);
			assert.equal(craftLabel({ ...item, tool_type: 'custom' }), '');
			assert.equal(craftLabel({ ...item, tool_id: 'webos:other' }), '');
			assert.equal(craftLabel({ ...item, name: item.name + '_2' }), '');
		}
	}
});

test('keep the actual names, input and results out of the grouped and single headings', () => {
	const token = (name) => ({
		attributes: Object.freeze({
			...call(name),
			arguments: '{"text":"private input"}',
			running_label: 'private input',
			display_label: 'private input'
		}),
		text: 'private output'
	});
	const write = token('webos_wordcraft_insert_text');
	const read = token('webos_wordcraft_read_document');
	assert.equal(craftLabel(write.attributes), 'WordCraft · Insert text');
	assert.equal(craftSummary([read, write, read]), 'WordCraft · Read text, Insert text, Read text');
	assert.equal(craftLabel(call('webos_gridcraft_grid_read_cells')), 'GridCraft · Read cells');
	assert.equal(
		craftLabel(call('webos_pdfcraft_pdf_inspect_pages')),
		'PdfCraft · Check page details'
	);
	assert.equal(write.attributes.name, 'webos_wordcraft_insert_text');
	assert.equal(craftSummary([read, token('search_web')]), '');
	assert.equal(craftSummary([read, token('webos_gridcraft_grid_read_cells')]), '');
});

test('fall back to the normal renderer for unknown or unconfirmed names', () => {
	for (const attrs of [
		undefined,
		{},
		{ name: 'webos_wordcraft_insert_text' },
		call('search_web'),
		call('webos_execute'),
		call('webos_pdfcraft_pdf_delete_page'),
		call('webos_files_inspect_folder'),
		call('constructor')
	]) {
		assert.equal(craftLabel(attrs), '');
	}
});
