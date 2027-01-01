import React, {
	useState,
	useEffect,
	useRef,
	type ReactNode,
	useImperativeHandle,
	forwardRef,
	useCallback,
} from 'react';
import {Box, useBoxMetrics, type DOMElement} from 'ink';
import {
	findChildAtPosition,
	findLastChildBefore,
	getChildLayout,
	measureAbsoluteLayout,
} from '../hooks/layout.js';
import {useMouse} from '../context/mouse-context.js';

export type ScrollViewRef = {
	/** Moves as a user would, also telling when the beginning is reached */
	scrollTo: (getOffset: (current: number) => number) => void;
	scrollToEnd: () => void;
	/** Scroll just enough to show a child, by index */
	scrollToChild: (index: number) => void;
	/** A single line inside a message taller than the viewport. */
	scrollToElement: (element: DOMElement) => void;
	/** Index of the lowest child on screen, or -1 */
	getLastVisibleChild: () => number;
};

/** Where the user is in the content */
export type ScrollPosition = {
	readonly offset: number;
	/** At the end, and staying there when the content grows */
	readonly isFollowing: boolean;
};

type Props = {
	/** Width of the visible viewport */
	readonly width: number;
	/** Height of the visible viewport */
	readonly height: number;
	/** Where it was the last time; the end if missing */
	readonly initialPosition?: ScrollPosition;
	/** Content to be rendered inside the scrollable area */
	readonly children: ReactNode;
	/**
	 * Identifies the first child. When it changes, older content was added
	 * before it, and what is on screen stays where it is.
	 */
	readonly firstChildKey?: string;
	/**
	 * Rows that something else takes above it now. When they change, the
	 * viewport begins further down or up, and the content stays where it is.
	 */
	readonly rowsAbove?: number;
	/** Called when the position changes, also because the content did */
	readonly onPositionChange?: (position: ScrollPosition) => void;
	/** Callback that is triggered when the scroll view hits the top */
	readonly onScrollToStart?: () => void;
	/** Lines to scroll per mouse wheel tick. Set to enable mouse wheel scrolling. */
	readonly mouseScrollLines?: number;
	/** Callback fired when a child element is clicked, with the child index. */
	readonly onChildClick?: (index: number) => void;
};

/**
 * A part of the screen that shows some rows of a content taller than it.
 * Uses negative margins to position content within a clipped viewport.
 */
const ScrollView = forwardRef<ScrollViewRef | undefined, Props>(
	(
		{
			width,
			height,
			children,
			initialPosition = {offset: 0, isFollowing: true},
			firstChildKey,
			rowsAbove = 0,
			onPositionChange,
			onScrollToStart,
			mouseScrollLines,
			onChildClick,
		}: Props,
		ref: React.Ref<ScrollViewRef | undefined>,
	) => {
		const containerRef = useRef<DOMElement>(null as unknown as DOMElement);
		// eslint-disable-next-line @typescript-eslint/no-restricted-types
		const viewportRef = useRef<DOMElement | null>(null);
		const [position, setPosition] = useState(initialPosition);
		// The new height comes one render after the rows that are above
		const [viewport, setViewport] = useState({height, rowsAbove});
		if (viewport.height !== height) {
			setViewport({height, rowsAbove});
			const added = rowsAbove - viewport.rowsAbove;
			if (added !== 0 && !position.isFollowing) {
				setPosition({
					...position,
					offset: Math.max(0, position.offset + added),
				});
			}
		}

		// The container never shrinks, so its size is the size of the content
		const {height: contentHeight} = useBoxMetrics(containerRef);
		const maxOffset = Math.max(0, contentHeight - height);
		const offset = position.isFollowing
			? maxOffset
			: Math.min(position.offset, maxOffset);

		// Several events can come before the next render
		const latestRef = useRef({offset, maxOffset});
		latestRef.current = {offset, maxOffset};

		const isMeasured = contentHeight > 0;
		const isAtEnd = offset >= maxOffset;
		useEffect(() => {
			if (isMeasured) onPositionChange?.({offset, isFollowing: isAtEnd});
		}, [isMeasured, offset, isAtEnd, onPositionChange]);

		// Older content was added above: move down by as much
		const measuredRef = useRef({firstChildKey, contentHeight});
		useEffect(() => {
			const previous = measuredRef.current;
			// The new size comes one render after the new children
			if (contentHeight === previous.contentHeight) return;
			measuredRef.current = {firstChildKey, contentHeight};
			if (
				previous.contentHeight > 0 &&
				previous.firstChildKey !== firstChildKey
			) {
				setPosition(current =>
					current.isFollowing
						? current
						: {
								...current,
								offset: current.offset + contentHeight - previous.contentHeight,
							},
				);
			}
		}, [contentHeight, firstChildKey]);

		/** Moves within the content, and returns where it is now. */
		const move = useCallback((wanted: number): number => {
			const latest = latestRef.current;
			latest.offset = Math.round(
				Math.max(0, Math.min(latest.maxOffset, wanted)),
			);
			setPosition({
				offset: latest.offset,
				isFollowing: latest.offset >= latest.maxOffset,
			});
			return latest.offset;
		}, []);

		const scrollTo = useCallback(
			(getOffset: (current: number) => number) => {
				if (move(getOffset(latestRef.current.offset)) === 0) {
					onScrollToStart?.();
				}
			},
			[move, onScrollToStart],
		);

		const reveal = (top: number, rows: number) => {
			const {offset: current} = latestRef.current;
			move(
				top < current || rows > height
					? top
					: Math.max(current, top + rows - height),
			);
		};

		useImperativeHandle(ref, () => ({
			scrollTo,
			scrollToEnd() {
				move(Number.MAX_SAFE_INTEGER);
			},
			scrollToElement(element) {
				const line = measureAbsoluteLayout(element);
				reveal(
					line.y - measureAbsoluteLayout(containerRef.current).y,
					line.height,
				);
			},
			scrollToChild(index) {
				const child = getChildLayout(containerRef.current, index);
				if (child) reveal(child.y, child.height);
			},
			getLastVisibleChild: () =>
				findLastChildBefore(
					containerRef.current,
					latestRef.current.offset + height,
				),
		}));

		// Handle mouse scroll and click events internally
		useMouse(
			useCallback(
				event => {
					// Bounds check: ignore events outside the viewport
					const viewport = viewportRef.current;
					if (viewport) {
						const vp = measureAbsoluteLayout(viewport);
						const cx = event.col - 1;
						const cy = event.row - 1;
						if (
							cx < vp.x ||
							cx >= vp.x + vp.width ||
							cy < vp.y ||
							cy >= vp.y + vp.height
						) {
							return false;
						}
					}

					if (mouseScrollLines !== undefined) {
						if (event.name === 'scroll-up') {
							scrollTo(curr => curr - mouseScrollLines);
							return true;
						}

						if (event.name === 'scroll-down') {
							scrollTo(curr => curr + mouseScrollLines);
							return true;
						}
					}

					if (onChildClick && event.name === 'left-press') {
						const container = containerRef.current;
						if (!container) return false;

						const clickX = event.col - 1;
						const clickY = event.row - 1;
						const containerLayout = measureAbsoluteLayout(container);
						const relativeX = clickX - containerLayout.x;
						const relativeY = clickY - containerLayout.y;
						const childIndex = findChildAtPosition(
							container,
							relativeX,
							relativeY,
						);

						if (childIndex >= 0) {
							onChildClick(childIndex);
							return true;
						}
					}

					return false;
				},
				[mouseScrollLines, onChildClick, scrollTo],
			),
			{isActive: mouseScrollLines !== undefined || onChildClick !== undefined},
		);

		return (
			<Box
				ref={viewportRef}
				flexDirection="column"
				overflow="hidden"
				width={width}
				height={height}
			>
				<Box
					ref={containerRef}
					flexShrink={0}
					width="100%"
					flexDirection="column"
					// Apply negative margin to shift content based on scroll offset
					// Note: margin is used instead of padding as it properly moves content out of view
					marginTop={-offset}
				>
					{children}
				</Box>
			</Box>
		);
	},
);

ScrollView.displayName = 'ScrollView';

export default ScrollView;
