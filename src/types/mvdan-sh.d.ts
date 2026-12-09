declare module "mvdan-sh" {
  namespace sh {
    interface SyntaxNode {
      Pos(): { Offset(): number };
      End(): { Offset(): number };
      Args?: SyntaxNode[];
      Assigns?: SyntaxNode[];
      Parts?: SyntaxNode[];
      Value?: string | SyntaxNode;
      Name?: SyntaxNode;
      Word?: SyntaxNode;
      Dollar?: boolean;
    }
  }
  const sh: {
    syntax: {
      NewParser(): { Parse(source: string, name: string): sh.SyntaxNode };
      NewPrinter(): { Print(node: sh.SyntaxNode): string };
      Walk(
        node: sh.SyntaxNode,
        visitor: (node: sh.SyntaxNode | null) => boolean,
      ): void;
      NodeType(node: sh.SyntaxNode): string;
    };
  };
  export default sh;
}
