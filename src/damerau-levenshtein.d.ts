declare module 'damerau-levenshtein' {
  export default function editDistance(left: string, right: string): {
    steps: number;
    relative: number;
    similarity: number;
  };
}
