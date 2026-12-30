import React, {useState} from 'react';
import {Box, Text, useInput, usePaste} from 'ink';
import type {SearchMode} from '../hooks/use-chat-search.js';
import TextInput from './text-input.js';

type SearchInputProps = {
	readonly mode: SearchMode;
	readonly value: string;
	readonly onChange: (value: string) => void;
	readonly onSubmit: (value: string) => void;
	readonly onCancel: () => void;
	readonly isSearching?: boolean;
	/** Missing until the answer to what is typed now has come */
	readonly resultCount?: number;
};

export default function SearchInput({
	mode,
	value,
	onChange,
	onSubmit,
	onCancel,
	isSearching = false,
	resultCount,
}: SearchInputProps) {
	useInput((_input, key) => {
		if (key.escape) {
			onCancel();
		}
	});

	const [cursorOffset, setCursorOffset] = useState<
		{offset: number} | undefined
	>(undefined);
	usePaste(text => {
		const updated = value + text.replaceAll(/\s+/g, ' ');
		onChange(updated);
		setCursorOffset({offset: updated.length});
	});

	return (
		<Box flexShrink={0} columnGap={2}>
			<Box flexGrow={1} flexShrink={1} flexBasis={0}>
				<Text bold color="cyan">
					{mode === 'people' ? '@ ' : '/ '}
				</Text>
				<TextInput
					showCursor
					cursorOffset={cursorOffset}
					placeholder={
						mode === 'people' ? 'Name of a person' : 'Name of a chat'
					}
					value={value}
					onChange={onChange}
					onSubmit={onSubmit}
				/>
			</Box>
			<Text dimColor>
				{isSearching
					? 'Searching'
					: resultCount === undefined
						? ''
						: `${resultCount} found`}
			</Text>
		</Box>
	);
}
