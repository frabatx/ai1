import React, {useEffect, useRef, type ReactNode} from 'react';
import {Box, useBoxMetrics, type DOMElement} from 'ink';

/** Gives its content the rows left free by what is around it. */
export default function FreeSpace({
	children,
	maxRows,
	onRowsChange,
}: {
	readonly children: (rows: number) => ReactNode;
	/** Takes no more than this, if there is plenty */
	readonly maxRows?: number;
	readonly onRowsChange?: (rows: number) => void;
}) {
	const ref = useRef<DOMElement>(null as unknown as DOMElement);
	const {height} = useBoxMetrics(ref);
	useEffect(() => {
		onRowsChange?.(height);
	}, [height, onRowsChange]);
	return (
		<Box
			ref={ref}
			flexDirection="column"
			flexGrow={maxRows === undefined ? 1 : 0}
			flexShrink={1}
			flexBasis={maxRows ?? 0}
			overflow="hidden"
		>
			{height > 0 && children(height)}
		</Box>
	);
}
