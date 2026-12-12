
pipeline {
    agent any

    tools {
        nodejs 'NodeJS-22'
    }

    stages {
        stage('Verify Environment') {
            steps {
                sh '''
                    echo "Node.js version:"
                    node --version

                    echo "NPM version:"
                    npm --version

                    echo "Docker version:"
                    docker --version
                '''
            }
        }

        stage('Install Dependencies') {
            steps {
                sh '''
                    for service in auth-service order-service payment-service frontend; do
                        echo "Installing $service dependencies"
                        cd "$WORKSPACE/$service"
                        npm ci
                    done
                '''
            }
        }

        stage('Integration Tests') {
            steps {
                sh 'node scripts/test.js'
            }
        }

        stage('Build Docker Images') {
            steps {
                sh '''
                    for service in auth-service order-service payment-service frontend; do
                        echo "Building Docker image for $service"
                        docker build -t "$service:$BUILD_NUMBER" "$WORKSPACE/$service"
                    done
                '''
            }
        }
    }
}
