import React, {useCallback, useEffect, useRef, useState} from 'react';
import {
	Box,
	Text,
	useInput,
	useBoxMetrics,
	useWindowSize,
	type DOMElement,
} from 'ink';
import type {Thread} from '../../types/instagram.js';
import {useMouse} from '../context/mouse-context.js';
import {getColumnWidth} from '../../utils/text-utils.js';
import {measureAbsoluteLayout} from '../hooks/layout.js';
import CompactThreadItem from './compact-thread-item.js';
import ThreadItem from './thread-item.js';

/** Where the user is in the list: the chat counts, not its row */
export type ThreadListPosition = {
	readonly threadId: string | undefined;
	/** Used when the chat is no longer in the list */
	readonly index: number;
	readonly offset: number;
	/** How many rows fit on screen */
	readonly rows?: number;
};

type ThreadListProperties = {
	readonly threads: Thread[];
	readonly onSelect: (thread: Thread) => void;
	readonly onScrollToBottom?: () => void;
	/** Marks a chat as read, or as still to read */
	readonly onToggleUnread?: (thread: Thread) => void;
	/** One row for each chat */
	readonly isCompact?: boolean;
	/** While searching letters are typed, so only the arrows move */
	readonly isSearchMode?: boolean;
	/** Whether a chat can be chosen; without it nothing is highlighted */
	readonly isActive?: boolean;
	readonly emptyMessage?: string;
	/** Texts not sent yet, by chat */
	readonly drafts?: ReadonlyMap<string, string>;
	readonly initialPosition?: ThreadListPosition;
	readonly onPositionChange?: (position: ThreadListPosition) => void;
};

/** Height of a chat, always the same because its text is truncated to fit */
export const getThreadRows = (isCompact: boolean) => (isCompact ? 1 : 4);
// Rows left below the selection when more threads start loading
const loadMoreMargin = 5;

/** Index of the visible chat under a 1-based terminal row, or -1 outside the list */
const getRowAt = (
	container: DOMElement,
	terminalRow: number,
	itemHeight: number,
): number => {
	const {y, height} = measureAbsoluteLayout(container);
	const relativeY = terminalRow - 1 - y;
	return relativeY < 0 || relativeY >= height
		? -1
		: Math.floor(relativeY / itemHeight);
};

const clamp = (value: number, min: number, max: number) =>
	Math.max(min, Math.min(max, value));

export default function ThreadList({
	threads,
	onSelect,
	onScrollToBottom,
	onToggleUnread,
	isCompact = false,
	isSearchMode = false,
	isActive = true,
	emptyMessage = 'No chats here',
	drafts,
	initialPosition,
	onPositionChange,
}: ThreadListProperties) {
	const [position, setPosition] = useState<ThreadListPosition>(
		initialPosition ?? {threadId: undefined, index: 0, offset: 0},
	);
	const [hoveredIndex, setHoveredIndex] = useState(-1);
	const {columns} = useWindowSize();
	const itemHeight = getThreadRows(isCompact);

	const containerReference = useRef<DOMElement>(null as unknown as DOMElement);

	// useBoxMetrics re-renders automatically on layout changes (terminal resize, sibling changes, etc.)
	const {height: containerHeight, hasMeasured} =
		useBoxMetrics(containerReference);
	const viewportSize = hasMeasured
		? Math.max(1, Math.floor(containerHeight / itemHeight))
		: 10; // sensible default until the first layout pass

	// New messages reorder the list: the selection stays on the same chat
	const lastIndex = Math.max(0, threads.length - 1);
	const foundIndex = threads.findIndex(({id}) => id === position.threadId);
	const selectedIndex =
		foundIndex === -1 ? clamp(position.index, 0, lastIndex) : foundIndex;
	const selectedId = threads[selectedIndex]?.id;
	const scrollOffset = clamp(
		clamp(position.offset, selectedIndex - viewportSize + 1, selectedIndex),
		0,
		Math.max(0, threads.length - viewportSize),
	);

	useEffect(() => {
		// Until the list is there, keep the place to go back to
		if (selectedId === undefined || !hasMeasured) return;
		const current = {
			threadId: selectedId,
			index: selectedIndex,
			offset: scrollOffset,
			rows: viewportSize,
		};
		setPosition(previous =>
			previous.threadId === current.threadId &&
			previous.index === current.index &&
			previous.offset === current.offset
				? previous
				: current,
		);
		onPositionChange?.(current);
	}, [
		selectedId,
		selectedIndex,
		scrollOffset,
		viewportSize,
		hasMeasured,
		onPositionChange,
	]);

	// Several events can come before the next render
	const selectedIndexRef = useRef(selectedIndex);
	selectedIndexRef.current = selectedIndex;

	const move = useCallback(
		(step: number) => {
			const index = clamp(selectedIndexRef.current + step, 0, lastIndex);
			selectedIndexRef.current = index;
			setPosition(previous => ({
				threadId: threads[index]?.id,
				index,
				offset: previous.offset,
			}));

			// Trigger load more when getting close to the bottom
			if (step > 0 && index >= threads.length - loadMoreMargin) {
				onScrollToBottom?.();
			}
		},
		[threads, lastIndex, onScrollToBottom],
	);

	useInput(
		(input, key) => {
			if (key.downArrow || (!isSearchMode && input === 'j')) {
				move(1);
			} else if (key.upArrow || (!isSearchMode && input === 'k')) {
				move(-1);
			} else if (key.pageDown) {
				move(viewportSize);
			} else if (key.pageUp) {
				move(-viewportSize);
			} else if (key.return && !key.meta) {
				const thread = threads[selectedIndexRef.current];
				if (thread) onSelect(thread);
			} else if (!isSearchMode && input === 'u' && !key.ctrl && !key.meta) {
				const thread = threads[selectedIndexRef.current];
				if (thread) onToggleUnread?.(thread);
			}
		},
		{isActive},
	);

	// Handle mouse events for the thread list
	useMouse(
		useCallback(
			event => {
				// Scroll wheel moves the selected index and scrolls the viewport
				if (event.name === 'scroll-up' || event.name === 'scroll-down') {
					move(event.name === 'scroll-up' ? -1 : 1);
					return true;
				}

				const container = containerReference.current;
				if (!container) return false;
				const row = getRowAt(container, event.row, itemHeight);
				const index = row === -1 ? -1 : scrollOffset + row;

				// Track hover position for mouse hover highlighting
				if (event.name === 'move') {
					setHoveredIndex(index);
					return false;
				}

				// Click to select and open a thread
				const thread = threads[index];
				if (event.name === 'left-press' && thread) {
					setPosition({threadId: thread.id, index, offset: scrollOffset});
					onSelect(thread);
					return true;
				}

				return false;
			},
			[threads, scrollOffset, itemHeight, move, onSelect],
		),
		{isActive},
	);

	if (threads.length === 0) {
		return (
			<Box flexGrow={1} justifyContent="center" alignItems="center">
				<Text dimColor>{emptyMessage}</Text>
			</Box>
		);
	}

	// Measured on all threads so the column doesn't jump while scrolling
	const titleWidth = getColumnWidth(
		threads.map(thread => thread.title),
		Math.min(28, Math.floor(columns / 3)),
	);

	// Render only the threads that should be visible
	const visibleThreads = threads.slice(
		scrollOffset,
		scrollOffset + viewportSize,
	);

	return (
		<Box
			ref={containerReference}
			flexDirection="column"
			flexGrow={1}
			// Its height is the space there is, not what the rows would need
			flexBasis={0}
			overflow="hidden"
		>
			{visibleThreads.map((thread, index) => {
				// The actual index in the full threads array
				const absoluteIndex = scrollOffset + index;
				const item = {
					thread,
					isSelected: isActive && absoluteIndex === selectedIndex,
					isHovered: isActive && absoluteIndex === hoveredIndex,
					draft: drafts?.get(thread.id),
				};

				return (
					<Box key={thread.id} flexDirection="column" flexShrink={0}>
						{isCompact ? (
							<CompactThreadItem {...item} titleWidth={titleWidth} />
						) : (
							<ThreadItem {...item} />
						)}
					</Box>
				);
			})}
		</Box>
	);
}
