"""
Train PFVB's own emotion/distress classifier - genuine, offline-trained
(TF-IDF + Logistic Regression via scikit-learn). Not a call to any AI API.
Run: python train_emotion_classifier.py
Produces: emotion_classifier.joblib in the same folder.
"""
import sys
from pathlib import Path

import joblib
import numpy as np
from sklearn.feature_extraction.text import TfidfVectorizer
from sklearn.linear_model import LogisticRegression
from sklearn.metrics import classification_report, confusion_matrix, accuracy_score
from sklearn.model_selection import StratifiedKFold, cross_val_score, train_test_split
from sklearn.pipeline import Pipeline

sys.path.insert(0, str(Path(__file__).resolve().parent))
from emotion_training_data import TRAINING_DATA  # noqa: E402

texts = [t for t, _ in TRAINING_DATA]
labels = [l for _, l in TRAINING_DATA]

pipeline = Pipeline([
    ("tfidf", TfidfVectorizer(ngram_range=(1, 2), min_df=1, sublinear_tf=True, analyzer="word")),
    ("clf", LogisticRegression(max_iter=2000, class_weight="balanced", C=2.0)),
])

cv = StratifiedKFold(n_splits=5, shuffle=True, random_state=42)
cv_scores = cross_val_score(pipeline, texts, labels, cv=cv, scoring="accuracy")
print("=== 5-fold cross-validation accuracy ===")
print(f"Fold scores: {np.round(cv_scores, 3).tolist()}")
print(f"Mean: {cv_scores.mean():.3f}  (std: {cv_scores.std():.3f})")

X_train, X_test, y_train, y_test = train_test_split(texts, labels, test_size=0.2, stratify=labels, random_state=42)
pipeline.fit(X_train, y_train)
y_pred = pipeline.predict(X_test)
print("\n=== Held-out test set ===")
print(f"Accuracy: {accuracy_score(y_test, y_pred):.3f}")
print(classification_report(y_test, y_pred))
print("Confusion matrix:", sorted(set(labels)))
print(confusion_matrix(y_test, y_pred, labels=sorted(set(labels))))

pipeline.fit(texts, labels)  # retrain on all data for the shipped model
output_path = Path(__file__).resolve().parent / "emotion_classifier.joblib"
joblib.dump(pipeline, output_path)
print(f"\nSaved trained pipeline to {output_path}")
