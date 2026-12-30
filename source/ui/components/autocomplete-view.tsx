import React from 'react';
import {Box, Text} from 'ink';

type AutocompleteViewProps = {
	readonly suggestions: readonly string[];
	readonly selectedIndex: number;
	readonly isCompact?: boolean;
};

const MAX_SUGGESTIONS = 3;

export function AutocompleteView({
	suggestions,
	selectedIndex,
	isCompact = false,
}: AutocompleteViewProps) {
	if (suggestions.length === 0) {
		return null;
	}

	let visibleSuggestions: readonly string[];
	let startIndex = 0;
	const showScrollIndicators = suggestions.length > MAX_SUGGESTIONS;

	if (showScrollIndicators) {
		const offset = Math.floor(MAX_SUGGESTIONS / 2);
		startIndex = Math.max(0, selectedIndex - offset);
		startIndex = Math.min(startIndex, suggestions.length - MAX_SUGGESTIONS);
		visibleSuggestions = suggestions.slice(
			startIndex,
			startIndex + MAX_SUGGESTIONS,
		);
	} else {
		visibleSuggestions = suggestions;
	}

	return (
		<Box flexDirection="column" marginTop={isCompact ? 0 : 1}>
			{visibleSuggestions.map((suggestion, index) => {
				const actualIndex = startIndex + index;
				const isSelected = actualIndex === selectedIndex;
				return (
					<Text
						key={suggestion}
						wrap="truncate"
						color={isSelected ? 'magenta' : 'gray'}
						bold={isSelected}
						dimColor={!isSelected}
					>
						{isSelected ? (isCompact ? '> ' : '❯ ') : '  '}
						{suggestion}
					</Text>
				);
			})}
		</Box>
	);
}
