## Visualizer depth

| ID | Decision | Affects | Blocking? |
| :--- | :--- | :--- | :--- |
| SD-16 | **Visualizer depth.** Which run-inspector and DAG widgets ship (06 §Dynamic Branch Highlighting through §Emergency Triage Alert Banner). | 06 | No |

## **3.6.PL-05 Run inspector and DAG visualizer (core).**

This is the basic UI for understanding a workflow run:

- **Run inspector:** Shows the run's status, step history, errors, approvals, and relevant results.
- **DAG visualizer:** Shows the workflow as a graph of steps and their dependencies, with execution progress where available. DAG means "directed acyclic graph."

We will probably base our design on React Flow (38k GitHub stars): a customizable React component for building node-based editors and interactive diagrams. [Puck](https://puckeditor.com/docs/editor/overview) (14k GitHub stars) is an alternative.

There is an agentic workflow builder product built on React Flow called Workflow Builder. When you use Workflow Builder, React Flow still handles the canvas - nodes, edges, drag-to-connect, pan and zoom. Workflow Builder adds the production workflow editor layer on top: obstacle-avoiding edge routing, ELK auto-layout, schema-driven node configuration, design system, performance optimization at scale, and execution visualization.

It identifies the following shortcomings it adds on top of React Flow:

- **Obstacle-avoiding edge routing:** React Flow uses bezier curves by default. In dense graphs, edges cross through nodes and overlap each other. Implementing collision-free routing (libavoid-style) from scratch is a multi-week investment in computational geometry.
- **Auto-layout:** When a user imports a workflow, the canvas doesn't organize itself. ELK and Dagre integrations exist, but the React Flow Developer Survey found nearly 50% of teams had to implement custom auto-layout - most described it as more work than expected.
- **Schema-driven node configuration:** Each node type needs a configuration panel - a React component with form fields, validation rules, conditional logic, and styling.Production workflows need nodes with conditional fields, nested options, dynamic dropdowns populated from your API, file pickers, code editors, and validation logic. Schema-driven configuration panels – the kind that let you define a node's properties in JSON and get a fully functional form – require significant upfront investment to build well and to maintain as your node types evolve. With 15 node types, this becomes a significant ongoing maintenance burden as schemas evolve. 
- **Design system integration:** React Flow's visual defaults - node appearance, edge style, handles, selection state - are a starting point, not a finished product. Matching the editor to your product's visual language requires styling every component to align with your brand.
- **Performance at scale:** React Flow's maintainers have been candid: the library is not designed for very large-scale graphs. If your product serves enterprise customers with complex workflows, you'll spend meaningful time on virtualization, memoization, and render optimization.
- **Execution state visualization:** Displaying per-node execution state - running, succeeded, failed, skipped - directly on the canvas requires a purpose-built visualization layer: state management, overlay rendering, and edge state propagation.
- Validation and error states:  A workflow editor without structural validation will let users build broken workflows: disconnected nodes, missing required edges, orphaned branches, condition nodes with no false path. Adding canvas-level validation – visual error states on node cards, cross-node dependency checking, publish gates that block malformed workflows – is a distinct engineering track that compounds across every new node type you add.

"Core" indicates a basic version is proposed for launch; which advanced visualizations and widgets ship remains open under SD-16. See [visualizer scope](docs/requirements/RELEASE-SCOPE.md#L1155).

## **3.6.UR-04 Advanced visualizer widgets: comparative simulation lanes, billing tracker, quota monitor, upgrade banner, emergency triage banner, etc. (SD-16).**

These are optional enhancements to the basic run inspector:

- **Comparative lanes:** Show parallel alternatives side by side.
- **Billing and quota widgets:** Show spending, limits, and throttling.
- **Upgrade banner:** Indicate when workflow state was upgraded.
- **Emergency triage banner:** Highlight conditions needing operator attention.

The basic inspector is proposed for launch; SD-16 decides which advanced widgets, if any, ship with it. See [visualizer scope](docs/requirements/RELEASE-SCOPE.md#L1286).

