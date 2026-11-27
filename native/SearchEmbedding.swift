import Foundation
import NaturalLanguage

private struct Request: Decodable {
    let language: String
    let texts: [String]
}

private struct Response: Encodable {
    let revision: Int
    let vectors: [String?]
}

if let request = try? JSONDecoder().decode(Request.self, from: FileHandle.standardInput.readDataToEndOfFile()),
   let embedding = NLEmbedding.sentenceEmbedding(for: NLLanguage(rawValue: request.language)) {
    let vectors = request.texts.map { text -> String? in
        guard let vector = embedding.vector(for: text), vector.allSatisfy(\.isFinite),
              let peak = vector.map(abs).max(), peak > 0, peak.isFinite else { return nil }
        // Keep the on-disk index small while retaining cosine similarity.
        return Data(vector.map { UInt8(bitPattern: Int8(($0 / peak * 127).rounded())) }).base64EncodedString()
    }
    FileHandle.standardOutput.write(try JSONEncoder().encode(Response(revision: embedding.revision, vectors: vectors)))
} else {
    FileHandle.standardOutput.write(Data("null".utf8))
}
