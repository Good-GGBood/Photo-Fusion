use crate::t_common;
use crate::t_sqlite::Person;
use rusqlite::{Connection, OptionalExtension, params};
use rand::seq::SliceRandom;
use std::collections::{HashMap, HashSet};

/// Clustering progress information
#[derive(Clone, serde::Serialize)]
pub struct ClusterProgress {
    pub phase: String, // "graph", "iterate", "converged", "assign", "thumbnail"
    pub current: usize,
    pub total: usize,
}

/// Calculate cosine distance between two PRE-PARSED embeddings
/// Distance = 1.0 - Cosine Similarity
/// NOTE: Assumes input vectors are already normalized!
fn cosine_distance(emb1: &[f32], emb2: &[f32]) -> f32 {
    // Dot product of normalized vectors = cosine similarity
    let dot_product: f32 = emb1.iter().zip(emb2.iter()).map(|(x, y)| x * y).sum();

    // Clamp similarity to [-1.0, 1.0] to handle floating point errors
    let similarity = dot_product.clamp(-1.0, 1.0);
    1.0 - similarity
}

/// Helper: Parse raw byte embedding to normalized f32 vector
fn parse_embedding(bytes: &[u8]) -> Option<Vec<f32>> {
    // Embedding bytes should be tightly packed f32 values.
    // If not, skip this embedding instead of panicking.
    if !matches!(bytes.len(),512|2048) {
        return None;
    }
    let emb_vec: Vec<f32> = bytes
        .chunks_exact(4)
        .map(|chunk| {
            let arr = [chunk[0], chunk[1], chunk[2], chunk[3]];
            f32::from_le_bytes(arr)
        })
        .collect();

    // Normalize
    if emb_vec.iter().any(|x|!x.is_finite()) { return None; }
    let norm: f32 = emb_vec.iter().map(|x| x * x).sum::<f32>().sqrt();
    if norm.is_finite() && norm > 0.0 {
        Some(emb_vec.iter().map(|x| x / norm).collect())
    } else {
        None
    }
}

/// Edge in the similarity graph
#[derive(Clone)]
struct Edge {
    to: usize,   // Target node index
    weight: f32, // Edge weight (similarity = 1 - distance)
}

/// Insert edge into candidate list, maintaining at most max_edges entries sorted by weight descending.
/// If list is full and new weight is smaller than the smallest, it is dropped.
fn insert_top_k(candidates: &mut Vec<(usize, f32)>, edge: (usize, f32), max_edges: usize) {
    if candidates.len() < max_edges {
        candidates.push(edge);
        candidates.sort_by(|a, b| b.1.partial_cmp(&a.1).unwrap_or(std::cmp::Ordering::Equal));
    } else {
        // Find the smallest weight (last element after sort)
        if let Some(&(_, min_weight)) = candidates.last() {
            if edge.1 > min_weight {
                candidates.pop();
                candidates.push(edge);
                candidates
                    .sort_by(|a, b| b.1.partial_cmp(&a.1).unwrap_or(std::cmp::Ordering::Equal));
            }
        }
    }
}

/// Run Chinese Whispers clustering on ALL faces
///
/// Memory-optimized:
/// 1. Uses slim face data (id, file_id, embedding_bytes) instead of full Face structs
/// 2. Prunes candidate edges to Top-K during build (not after), bounding memory at N * K_NEIGHBORS
/// 3. Pre-parses all embeddings once to avoid allocations in inner loop
/// Original Chinese Whispers on a pinned catalog. Existing assignments seed
/// locked labels, so adding photos cannot erase people or manual corrections.
pub(crate) fn cluster_faces_with_connection<F,C>(
    conn:&Connection, library:Option<&str>, threshold:f32, mut progress_fn:F, is_cancelled_fn:C,
) -> Result<usize,String>
where F:FnMut(ClusterProgress), C:Fn()->bool {
    const K_NEIGHBORS: usize = t_common::K_NEIGHBORS;
    if !threshold.is_finite() || threshold<=0.0 || threshold>2.0 {return Err("人脸聚类阈值无效".into());}
    conn.execute_batch(include_str!("../../deployment/librephotos/fusion_faces.sql")).map_err(|e|e.to_string())?;
    let scope=if library.is_some(){format!("JOIN afiles a ON a.id=f.file_id JOIN afolders b ON b.id=a.folder_id WHERE {} AND ",crate::t_sqlite::AFile::face_scope_sql())}else{"WHERE ".to_string()};
    let mut statement=conn.prepare(&format!("SELECT f.id,f.file_id,f.embedding,p.id,s.incarnation,s.revision,ps.incarnation FROM faces f LEFT JOIN persons p ON p.id=f.person_id LEFT JOIN fusion_person_state ps ON ps.person_id=p.id LEFT JOIN fusion_face_state s ON s.face_id=f.id {scope} COALESCE(s.ignored,0)=0 AND COALESCE(s.deleted,0)=0 ORDER BY f.id")).map_err(|e|e.to_string())?;
    let records=statement.query_map([],|row|Ok((row.get::<_,i64>(0)?,row.get::<_,i64>(1)?,row.get::<_,Option<Vec<u8>>>(2)?,row.get::<_,Option<i64>>(3)?,row.get::<_,String>(4)?,row.get::<_,i64>(5)?,row.get::<_,Option<String>>(6)?))).map_err(|e|e.to_string())?.collect::<Result<Vec<_>,_>>().map_err(|e|e.to_string())?;
    drop(statement);
    let original:Vec<Option<i64>>=records.iter().map(|r|r.3).collect();
    let stamps:Vec<_>=records.iter().map(|r|(r.4.clone(),r.5,r.6.clone())).collect();
    let mut slim_faces:Vec<_>=records.into_iter().map(|(id,file,embedding,_,_,_,_)|(id,file,embedding)).collect();
    let n = slim_faces.len();
    if n == 0 {
        return Ok(0);
    }

    // 3. Pre-parse embeddings (do this once)
    let mut parsed_embeddings: Vec<Option<Vec<f32>>> = Vec::with_capacity(n);
    for (_id, _file_id, embedding_bytes) in &mut slim_faces {
        parsed_embeddings.push(embedding_bytes.as_deref().and_then(parse_embedding));
        embedding_bytes.take();
    }
    let usable:Vec<bool>=parsed_embeddings.iter().map(Option::is_some).collect();

    // 4. Build K-NN Graph with early Top-K pruning
    //    candidate_lists memory is bounded at N * K_NEIGHBORS entries
    let mut candidate_lists: Vec<Vec<(usize, f32)>> = vec![Vec::new(); n];
    let total_pairs = n.saturating_mul(n.saturating_sub(1)) / 2;
    let mut pairs_done: usize = 0;
    let mut last_pct = 0;

    for i in 0..n {
        // Check for cancellation
        if is_cancelled_fn() {
            return Ok(0);
        }

        if let Some(emb_i) = &parsed_embeddings[i] {
            for j in (i + 1)..n {
                if let Some(emb_j) = &parsed_embeddings[j] {
                    // Faces in the same file cannot be edges (prevents merging distinct people in same photo)
                    if emb_i.len()!=emb_j.len() || slim_faces[i].1 == slim_faces[j].1 {
                        pairs_done += 1;
                        continue;
                    }

                    let dist = cosine_distance(emb_i, emb_j);

                    if dist < threshold {
                        let weight = 1.0 - dist;
                        // Square weight to punish weak links further
                        let adjusted_weight = weight * weight;

                        insert_top_k(&mut candidate_lists[i], (j, adjusted_weight), K_NEIGHBORS);
                        insert_top_k(&mut candidate_lists[j], (i, adjusted_weight), K_NEIGHBORS);
                    }
                }
                pairs_done += 1;
            }
        } else {
            pairs_done += n.saturating_sub(i + 1);
        }

        // Report progress every 5%
        let current_pct = if total_pairs > 0 {
            pairs_done * 100 / total_pairs
        } else {
            100
        };
        if current_pct >= last_pct + 5 || pairs_done == total_pairs {
            progress_fn(ClusterProgress {
                phase: "graph".to_string(),
                current: current_pct,
                total: 100,
            });
            last_pct = current_pct;
        }
    }

    // 5. Build final graph from pruned candidate lists (edges already Top-K)
    let mut graph: Vec<Vec<Edge>> = vec![Vec::new(); n];

    for (i, candidates) in candidate_lists.iter().enumerate() {
        for &(to, weight) in candidates {
            graph[i].push(Edge { to, weight });
        }
    }

    // Free graph-building allocations before Chinese Whispers
    drop(candidate_lists);
    drop(parsed_embeddings);

    // 6. Run Chinese Whispers Algorithm
    let mut people:Vec<i64>=original.iter().flatten().copied().collect();people.sort_unstable();people.dedup();
    let anchors:HashMap<i64,usize>=people.iter().enumerate().map(|(label,person)|(*person,label)).collect();
    let seed_people:HashMap<usize,i64>=anchors.iter().map(|(person,label)|(*label,*person)).collect();
    let fixed_in_photo:HashSet<(i64,usize)>=original.iter().enumerate().filter_map(|(i,p)|p.map(|person|(slim_faces[i].1,anchors[&person]))).collect();
    let mut labels: Vec<usize> = original.iter().enumerate().map(|(i,p)|p.map(|person|anchors[&person]).unwrap_or(people.len()+i)).collect();
    // Seed new neighbors from the closest established person before label
    // propagation. A large batch of new matching faces must not outvote their
    // sole named anchor merely because the batch has more vertices.
    for node in 0..n {
        if original[node].is_some() {continue;}
        if let Some(edge)=graph[node].iter().filter(|edge|original[edge.to].is_some() && !fixed_in_photo.contains(&(slim_faces[node].1,labels[edge.to])))
            .max_by(|a,b|a.weight.total_cmp(&b.weight).then_with(||labels[b.to].cmp(&labels[a.to]))) {
            labels[node]=labels[edge.to];
        }
    }
    let mut order: Vec<usize> = (0..n).collect();
    let mut rng = rand::thread_rng();
    let max_iterations = 20;

    for iter in 0..max_iterations {
        // Check for cancellation
        if is_cancelled_fn() {
            return Ok(0);
        }

        let mut changed = false;

        progress_fn(ClusterProgress {
            phase: "iterate".to_string(),
            current: iter + 1,
            total: max_iterations,
        });

        order.shuffle(&mut rng);

        for &node in &order {
            if original[node].is_some() || graph[node].is_empty() {
                continue;
            }

            // Count weighted votes
            let mut label_weights: HashMap<usize, f32> = HashMap::new();
            for edge in &graph[node] {
                let neighbor_label = labels[edge.to];
                // A different anchored face on the same photo cannot be this
                // new face, even when a path through another photo links them.
                if fixed_in_photo.contains(&(slim_faces[node].1,neighbor_label)) {continue;}
                *label_weights.entry(neighbor_label).or_insert(0.0) += edge.weight;
            }

            // Find best label
            let best_label = label_weights
                .into_iter()
                .max_by(|a, b| a.1.total_cmp(&b.1).then_with(||seed_people.contains_key(&a.0).cmp(&seed_people.contains_key(&b.0))).then_with(||b.0.cmp(&a.0)))
                .map(|(label, _)| label)
                .unwrap_or(labels[node]);

            if labels[node] != best_label {
                labels[node] = best_label;
                changed = true;
            }
        }

        if !changed {
            progress_fn(ClusterProgress {
                phase: "converged".to_string(),
                current: iter + 1,
                total: max_iterations,
            });
            break;
        }
    }

    // Check for cancellation before assignment
    if is_cancelled_fn() {
        return Ok(0);
    }

    // 6. Collect clusters
    let mut cluster_map: HashMap<usize, Vec<usize>> = HashMap::new();
    for (i, &label) in labels.iter().enumerate() {
        // if !graph[i].is_empty() {
        cluster_map.entry(label).or_default().push(i);
        // }
    }
    drop(graph);
    drop(labels);
    drop(order);

    // 7. Filter clusters
    const MIN_SAMPLES: usize = t_common::MIN_SAMPLES;
    let valid_clusters: Vec<_> = cluster_map
        .into_iter()
        .filter(|(_, face_indices)| face_indices.len() >= MIN_SAMPLES && face_indices.iter().any(|i|usable[*i]))
        .collect();

    let total_clusters = valid_clusters.len();

    // Commit all new assignments together. Graph work/cancellation cannot leave
    // deleted names or a partially rebuilt people list behind.
    let transaction=conn.unchecked_transaction().map_err(|e|e.to_string())?;
    let current_sql=format!("SELECT f.person_id,s.incarnation,s.revision,ps.incarnation,f.file_id FROM faces f LEFT JOIN fusion_face_state s ON s.face_id=f.id LEFT JOIN fusion_person_state ps ON ps.person_id=f.person_id {scope} f.id=?1 AND COALESCE(s.ignored,0)=0 AND COALESCE(s.deleted,0)=0");
    // A human can move, hide or remove an anchor while the graph is being
    // built. A reused row id or a replaced anchor is never a valid old seed.
    for (i,person) in original.iter().enumerate() {
        if person.is_none(){continue;}
        let current:Option<(Option<i64>,String,i64,Option<String>,i64)>=transaction.query_row(&current_sql,[slim_faces[i].0],|r|Ok((r.get(0)?,r.get(1)?,r.get(2)?,r.get(3)?,r.get(4)?))).optional().map_err(|e|e.to_string())?;
        if current!=Some((*person,stamps[i].0.clone(),stamps[i].1,stamps[i].2.clone(),slim_faces[i].1)){return Err("人物归属或可见范围在分组期间改变，请重新更新人物分组".into());}
    }

    for (cluster_idx, (label, cluster_face_indices)) in valid_clusters.into_iter().enumerate() {
        if is_cancelled_fn() {
            return Ok(0);
        }

        progress_fn(ClusterProgress {
            phase: "assign".to_string(),
            current: cluster_idx + 1,
            total: total_clusters,
        });

        let mut person_id=seed_people.get(&label).copied();
        if let Some(id)=person_id {
            let exists:bool=transaction.query_row("SELECT EXISTS(SELECT 1 FROM persons WHERE id=?1)",[id],|r|r.get(0)).map_err(|e|e.to_string())?;
            if !exists {return Err("人物关系在聚类期间发生变化，请重新分析".into());}
        }
        for face_idx in cluster_face_indices {
            if is_cancelled_fn() {return Ok(0);}
            if original[face_idx].is_some() || !usable[face_idx] {continue;}
            let face=slim_faces[face_idx].0;
            let current:Option<(Option<i64>,String,i64,Option<String>,i64)>=transaction.query_row(&current_sql,[face],|r|Ok((r.get(0)?,r.get(1)?,r.get(2)?,r.get(3)?,r.get(4)?))).optional().map_err(|e|e.to_string())?;
            if current!=Some((None,stamps[face_idx].0.clone(),stamps[face_idx].1,None,slim_faces[face_idx].1)) {continue;}
            if person_id.is_none() {
                transaction.execute("INSERT INTO persons(name,created_at) VALUES(NULL,?1)",[chrono::Utc::now().timestamp()]).map_err(|e|e.to_string())?;
                let id=transaction.last_insert_rowid();transaction.execute("UPDATE persons SET name=?1 WHERE id=?2",params![format!("Person {id}"),id]).map_err(|e|e.to_string())?;person_id=Some(id);
            }
            let id=person_id.ok_or("人物编号无效")?;
            transaction.execute("UPDATE faces SET person_id=?1 WHERE id=?2 AND person_id IS NULL AND NOT EXISTS(SELECT 1 FROM faces other WHERE other.file_id=faces.file_id AND other.person_id=?1 AND other.id<>faces.id)",params![id,face]).map_err(|e|e.to_string())?;
        }
    }
    if is_cancelled_fn() {return Ok(0);}
    transaction.commit().map_err(|e|e.to_string())?;
    drop(slim_faces);

    // 9. Generate thumbnails
    progress_fn(ClusterProgress {
        phase: "thumbnail".to_string(),
        current: 0,
        total: total_clusters,
    });

    if let Some(library)=library {Person::update_all_thumbnails_with_conn(conn,Some(library))?;}

    progress_fn(ClusterProgress {
        phase: "thumbnail".to_string(),
        current: total_clusters,
        total: total_clusters,
    });

    conn.query_row("SELECT COUNT(*) FROM persons p WHERE EXISTS(SELECT 1 FROM faces f WHERE f.person_id=p.id)",[],|r|r.get::<_,i64>(0)).map(|n|n as usize).map_err(|e|e.to_string())
}

#[cfg(test)]
mod stable_tests {
    use super::*;
    use std::cell::Cell;
    fn fixture()->Connection {
        let c=Connection::open_in_memory().unwrap();c.execute_batch("PRAGMA foreign_keys=ON;CREATE TABLE afiles(id INTEGER PRIMARY KEY);CREATE TABLE persons(id INTEGER PRIMARY KEY AUTOINCREMENT,name TEXT,cover_face_id INTEGER,thumbnail BLOB,created_at INTEGER);CREATE TABLE faces(id INTEGER PRIMARY KEY AUTOINCREMENT,file_id INTEGER,bbox TEXT,embedding BLOB,person_id INTEGER,created_at INTEGER,FOREIGN KEY(file_id) REFERENCES afiles(id),FOREIGN KEY(person_id) REFERENCES persons(id) ON DELETE SET NULL);").unwrap();
        c.execute_batch(include_str!("../../deployment/librephotos/fusion_faces.sql")).unwrap();c
    }
    fn face(c:&Connection,id:i64,file:i64,person:Option<i64>,axis:usize) {
        let mut vector=vec![0.0f32;512];vector[axis]=1.0;let bytes:Vec<u8>=vector.iter().flat_map(|v|v.to_le_bytes()).collect();
        c.execute("INSERT OR IGNORE INTO afiles VALUES(?1)",[file]).unwrap();
        c.execute("INSERT INTO faces(id,file_id,bbox,embedding,person_id,created_at) VALUES(?1,?2,'{}',?3,?4,1)",params![id,file,bytes,person]).unwrap();
    }
    fn assignment(c:&Connection,id:i64)->Option<i64>{c.query_row("SELECT person_id FROM faces WHERE id=?1",[id],|r|r.get(0)).unwrap()}
    #[test]
    fn shared_face_clusters_preserve_ids_names_and_same_photo_separation() {
        let c=fixture();c.execute("INSERT INTO persons(id,name) VALUES(101,'小明'),(202,'小红')",[]).unwrap();
        face(&c,1,1,Some(101),0);face(&c,2,2,Some(202),1);face(&c,3,3,None,0);face(&c,4,4,None,1);face(&c,5,1,None,0);
        assert_eq!(cluster_faces_with_connection(&c,None,0.42,|_|{},||false).unwrap(),3);
        assert_eq!(assignment(&c,1),Some(101));assert_eq!(assignment(&c,2),Some(202));assert_eq!(assignment(&c,3),Some(101));assert_eq!(assignment(&c,4),Some(202));assert_ne!(assignment(&c,5),Some(101));
        c.execute("UPDATE persons SET name='手机修改后的名字' WHERE id=101",[]).unwrap();
        let snapshot=||c.prepare("SELECT id,name FROM persons ORDER BY id").unwrap().query_map([],|r|Ok((r.get::<_,i64>(0)?,r.get::<_,Option<String>>(1)?))).unwrap().collect::<Result<Vec<_>,_>>().unwrap();
        let before=snapshot();let original= (1..=5).map(|id|assignment(&c,id)).collect::<Vec<_>>();
        assert_eq!(cluster_faces_with_connection(&c,None,0.42,|_|{},||false).unwrap(),3);assert_eq!(snapshot(),before);assert_eq!((1..=5).map(|id|assignment(&c,id)).collect::<Vec<_>>(),original);
    }
    #[test]
    fn shared_face_cluster_cancellation_rolls_back_new_people_and_assignments() {
        let c=fixture();for (id,axis) in [(1,0),(2,0),(3,1),(4,1)] {face(&c,id,id,None,axis);}
        let stop=Cell::new(false);
        let result=cluster_faces_with_connection(&c,None,0.42,|p|{if p.phase=="assign"&&p.current==2 {stop.set(true);}},||stop.get()).unwrap();
        assert_eq!(result,0);assert_eq!(c.query_row("SELECT COUNT(*) FROM persons",[],|r|r.get::<_,i64>(0)).unwrap(),0);assert!((1..=4).all(|id|assignment(&c,id).is_none()));
    }
    #[test]
    fn shared_face_clusters_respect_reviewed_unknowns_and_later_manual_assignments() {
        let c=fixture();c.execute("INSERT INTO persons(id,name) VALUES(1,'甲'),(2,'乙')",[]).unwrap();face(&c,1,1,Some(1),0);face(&c,2,2,None,0);face(&c,3,3,None,0);
        c.execute("UPDATE fusion_face_state SET manual=1,ignored=1 WHERE face_id=3",[]).unwrap();
        let changed=Cell::new(false);
        cluster_faces_with_connection(&c,None,0.42,|p|{if p.phase=="converged"&&!changed.replace(true) {c.execute("UPDATE faces SET person_id=2 WHERE id=2",[]).unwrap();}},||false).unwrap();
        assert_eq!(assignment(&c,2),Some(2));assert_eq!(assignment(&c,3),None);assert_eq!(c.query_row("SELECT ignored FROM fusion_face_state WHERE face_id=3",[],|r|r.get::<_,i64>(0)).unwrap(),1);
    }
    #[test]
    fn shared_face_clusters_reject_invalid_vectors_and_thresholds() {
        let c=fixture();face(&c,1,1,None,0);c.execute("UPDATE faces SET embedding=?1 WHERE id=1",[vec![0u8;16]]).unwrap();
        assert_eq!(cluster_faces_with_connection(&c,None,0.42,|_|{},||false).unwrap(),0);
        for value in [f32::NAN,f32::INFINITY,0.0,-1.0,2.1] {assert!(cluster_faces_with_connection(&c,None,value,|_|{},||false).is_err());}
        for value in [f32::NAN,f32::INFINITY,0.0] {let bytes:Vec<u8>=vec![value;512].iter().flat_map(|v|v.to_le_bytes()).collect();assert!(parse_embedding(&bytes).is_none());}
    }
    #[test]
    fn shared_face_clusters_reject_replaced_anchors_and_never_label_reused_face_ids(){
        let c=fixture();c.execute("INSERT INTO persons(id,name) VALUES(1,'甲'),(2,'乙')",[]).unwrap();face(&c,1,1,Some(1),0);face(&c,2,2,None,0);
        let changed=Cell::new(false);
        let result=cluster_faces_with_connection(&c,None,0.42,|p|{if p.phase=="converged"&&!changed.replace(true){c.execute("UPDATE faces SET person_id=2 WHERE id=1",[]).unwrap();}},||false);
        assert!(result.is_err());assert_eq!(assignment(&c,1),Some(2));assert_eq!(assignment(&c,2),None);
        c.execute("UPDATE faces SET person_id=1 WHERE id=1",[]).unwrap();changed.set(false);
        cluster_faces_with_connection(&c,None,0.42,|p|{if p.phase=="converged"&&!changed.replace(true){c.execute("DELETE FROM faces WHERE id=2",[]).unwrap();face(&c,2,3,None,1);}},||false).unwrap();
        assert_eq!(assignment(&c,2),None,"A different face at a reused numeric id must not receive the old graph's label");
    }
}
