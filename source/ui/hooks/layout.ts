import {type DOMElement} from 'ink';

export type AbsoluteLayout = {
	readonly x: number;
	readonly y: number;
	readonly width: number;
	readonly height: number;
};

/**
 * Calculates the absolute position (in SGR terminal coordinates, 0-based) and size of an Ink DOM element.
 * It walks up the tree summing `getComputedLeft()` and `getComputedTop()` of Yoga nodes.
 */
export const measureAbsoluteLayout = (
	node: DOMElement | undefined,
): AbsoluteLayout => {
	if (!node) {
		return {x: 0, y: 0, width: 0, height: 0};
	}

	let x = 0;
	let y = 0;
	const width = node.yogaNode?.getComputedWidth() ?? 0;
	const height = node.yogaNode?.getComputedHeight() ?? 0;

	let currentNode: DOMElement | undefined = node;
	while (currentNode?.yogaNode) {
		x += currentNode.yogaNode.getComputedLeft();
		y += currentNode.yogaNode.getComputedTop();
		currentNode = currentNode.parentNode;
	}

	return {x, y, width, height};
};

type ChildLayout = {
	readonly x: number;
	readonly y: number;
	readonly width: number;
	readonly height: number;
};

/**
 * Position and size, relative to `container`, of the items of the list inside
 * it: the container has one child, the list, and the items are its children.
 */
const getChildLayouts = (
	container: DOMElement | undefined,
): Array<ChildLayout | undefined> => {
	const list = container?.childNodes[0] as DOMElement | undefined;
	if (!list?.yogaNode) return [];

	const {left, top} = list.yogaNode.getComputedLayout();
	return list.childNodes.map(node => {
		const layout = (node as DOMElement).yogaNode?.getComputedLayout();
		return (
			layout && {
				x: left + layout.left,
				y: top + layout.top,
				width: layout.width,
				height: layout.height,
			}
		);
	});
};

/** Position and size of an item of the list inside a container. */
export const getChildLayout = (
	container: DOMElement | undefined,
	index: number,
): ChildLayout | undefined => getChildLayouts(container)[index];

/**
 * Given a container node and a position relative to it, returns the index of
 * the item that contains the point, or -1 if there is none.
 */
export const findChildAtPosition = (
	container: DOMElement | undefined,
	x: number,
	y: number,
): number =>
	getChildLayouts(container).findIndex(
		layout =>
			layout !== undefined &&
			x >= layout.x &&
			x < layout.x + layout.width &&
			y >= layout.y &&
			y < layout.y + layout.height,
	);

/** Index of the last item that ends before `limit`, or -1 if there is none. */
export const findLastChildBefore = (
	container: DOMElement | undefined,
	limit: number,
	isVertical: boolean,
): number => {
	let last = -1;
	for (const [index, layout] of getChildLayouts(container).entries()) {
		if (!layout) continue;
		const end = isVertical ? layout.y + layout.height : layout.x + layout.width;
		if (end <= limit) last = index;
	}

	return last;
};
