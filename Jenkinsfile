
pipeline {
    agent any

    stages {
        stage('Checkout') {
            steps {
                echo 'Source code is downloaded by Jenkins.'
            }
        }

        stage('Install Dependencies') {
            steps {
                sh '''
                    for service in auth-service order-service payment-service frontend; do
                        echo "Installing dependencies for $service"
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
    }
}
