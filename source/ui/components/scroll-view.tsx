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

/**
 * Reference interface for programmatically controlling a ScrollView component.
 * Provides methods to scroll to specific positions and query current state.
 */
export type ScrollViewRef = {
	/** Scroll to a specific offset or calculate new offset based on current position */
	scrollTo: (
		currentOffset: number | ((currentOffset: number) => number),
		fireCallback?: boolean,
	) => void;
	/** Scroll to the beginning of the content */
	scrollToStart: (fireCallback?: boolean) => void;
	/** Scroll to the end of the content */
	scrollToEnd: (fireCallback?: boolean) => void;
	/** Scroll just enough to show a child, by index */
	scrollToChild: (index: number) => void;
	/** Index of the lowest child on screen, or -1 */
	getLastVisibleChild: () => number;
	/** Get the current scroll offset */
	getScrollOffset: () => number;
	/** Get the total content dimensions */
	getContentSize: () => {width: number; height: number};
};

/** Where the user is in the content */
export type ScrollPosition = {
	readonly offset: number;
	/** At the end, and staying there when the content grows */
	readonly isFollowing: boolean;
};

type ScrollDirection = 'vertical' | 'horizontal';

/**
 * Props for the ScrollView component.
 */
type Props = {
	/** Width of the visible viewport */
	readonly width: number;
	/** Height of the visible viewport */
	readonly height: number;
	/** Direction of scrolling - defaults to 'vertical' */
	readonly scrollDirection?: ScrollDirection;
	/** Initial scroll position when component mounts - defaults to 'end' */
	readonly initialScrollPosition?: 'start' | 'end' | ScrollPosition;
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
	/** Callback that is triggered when the scroll view hits the bottom */
	readonly onScrollToEnd?: () => void;
	/** Lines to scroll per mouse wheel tick. Set to enable mouse wheel scrolling. */
	readonly mouseScrollLines?: number;
	/** Callback fired when a child element is clicked, with the child index. */
	readonly onChildClick?: (index: number) => void;
};

/**
 * A scrollable container component that supports both vertical and horizontal scrolling.
 * Uses negative margins to position content within a clipped viewport.
 */
const ScrollView = forwardRef<ScrollViewRef | undefined, Props>(
	(
		{
			width,
			height,
			children,
			scrollDirection = 'vertical',
			initialScrollPosition = 'end',
			firstChildKey,
			rowsAbove = 0,
			onPositionChange,
			onScrollToStart,
			onScrollToEnd,
			mouseScrollLines,
			onChildClick,
		}: Props,
		ref: React.Ref<ScrollViewRef | undefined>,
	) => {
		const containerRef = useRef<DOMElement>(null as unknown as DOMElement);
		// eslint-disable-next-line @typescript-eslint/no-restricted-types
		const viewportRef = useRef<DOMElement | null>(null);
		const isVertical = scrollDirection === 'vertical';
		const [position, setPosition] = useState<ScrollPosition>(
			typeof initialScrollPosition === 'object'
				? initialScrollPosition
				: {offset: 0, isFollowing: initialScrollPosition === 'end'},
		);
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
		const content = useBoxMetrics(containerRef);
		const contentLength = isVertical ? content.height : content.width;
		const maxOffset = Math.max(
			0,
			contentLength - (isVertical ? height : width),
		);
		const offset = position.isFollowing
			? maxOffset
			: Math.min(position.offset, maxOffset);

		// Several events can come before the next render
		const latestRef = useRef({offset, maxOffset});
		latestRef.current = {offset, maxOffset};

		const isMeasured = contentLength > 0;
		const isAtEnd = offset >= maxOffset;
		useEffect(() => {
			if (isMeasured) onPositionChange?.({offset, isFollowing: isAtEnd});
		}, [isMeasured, offset, isAtEnd, onPositionChange]);

		// Older content was added above: move down by as much
		const measuredRef = useRef({firstChildKey, contentLength});
		useEffect(() => {
			const previous = measuredRef.current;
			// The new size comes one render after the new children
			if (contentLength === previous.contentLength) return;
			measuredRef.current = {firstChildKey, contentLength};
			if (
				previous.contentLength > 0 &&
				previous.firstChildKey !== firstChildKey
			) {
				setPosition(current =>
					current.isFollowing
						? current
						: {
								...current,
								offset: current.offset + contentLength - previous.contentLength,
							},
				);
			}
		}, [contentLength, firstChildKey]);

		/**
		 * Scroll to a specific offset, clamping to valid bounds.
		 * Accepts either a number or a function that calculates offset based on current position.
		 */
		const scrollTo = useCallback(
			(
				requested: number | ((currentOffset: number) => number),
				fireCallback = true,
			) => {
				const latest = latestRef.current;
				const wanted =
					typeof requested === 'number' ? requested : requested(latest.offset);
				const next = Math.round(
					Math.max(0, Math.min(latest.maxOffset, wanted)),
				);
				latest.offset = next;
				setPosition({
					offset: next,
					isFollowing:
						initialScrollPosition !== 'start' && next >= latest.maxOffset,
				});

				if (!fireCallback) return;
				if (next === 0) onScrollToStart?.();
				if (latest.maxOffset > 0 && next >= latest.maxOffset) {
					onScrollToEnd?.();
				}
			},
			[initialScrollPosition, onScrollToStart, onScrollToEnd],
		);

		const scrollToStart = useCallback(
			(fireCallback = true) => {
				scrollTo(0, fireCallback);
			},
			[scrollTo],
		);

		const scrollToEnd = useCallback(
			(fireCallback = true) => {
				scrollTo(Number.MAX_SAFE_INTEGER, fireCallback);
			},
			[scrollTo],
		);

		const scrollToChild = useCallback(
			(index: number) => {
				const layout = getChildLayout(containerRef.current, index);
				if (!layout) return;
				const start = isVertical ? layout.y : layout.x;
				const length = isVertical ? layout.height : layout.width;
				const viewport = isVertical ? height : width;
				scrollTo(current => {
					if (start < current || length > viewport) return start;
					return Math.max(current, start + length - viewport);
				}, false);
			},
			[scrollTo, isVertical, height, width],
		);

		useImperativeHandle(ref, () => ({
			scrollTo,
			scrollToStart,
			scrollToEnd,
			scrollToChild,
			getLastVisibleChild: () =>
				findLastChildBefore(
					containerRef.current,
					latestRef.current.offset + (isVertical ? height : width),
					isVertical,
				),
			getScrollOffset: () => latestRef.current.offset,
			getContentSize: () => ({width: content.width, height: content.height}),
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
				flexDirection={isVertical ? 'column' : 'row'}
				overflow="hidden"
				width={width}
				height={height}
			>
				<Box
					ref={containerRef}
					flexShrink={0}
					width={isVertical ? '100%' : undefined}
					height={isVertical ? undefined : '100%'}
					flexDirection={isVertical ? 'column' : 'row'}
					// Apply negative margin to shift content based on scroll offset
					// Note: margin is used instead of padding as it properly moves content out of view
					marginTop={isVertical ? -offset : undefined}
					// Note: the positive offset is not a typo. From testing somehow it is the correct way for setting horizontal offset
					marginLeft={isVertical ? undefined : offset}
				>
					{children}
				</Box>
			</Box>
		);
	},
);

ScrollView.displayName = 'ScrollView';

export default ScrollView;
